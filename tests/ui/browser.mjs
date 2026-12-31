// Drives a real headless Chrome over its debugging protocol. No packages: Node has WebSocket and fetch.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PLACES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

export const wait = ms => new Promise(r => setTimeout(r, ms))

export class Browser {
  /** `hosts` are names that lead to this machine, for pages that must not look like tests on localhost. */
  static async start({ hosts = [] } = {}) {
    const bin = PLACES.find(p => p && fs.existsSync(p))
    if (!bin) throw new Error('no Chrome found: set CHROME to its program')
    const b = new Browser()
    b.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodhog-chrome-'))
    // A profile of its own, thrown away afterwards, and nothing that calls home.
    b.process = spawn(bin, [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${b.dir}`, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--hide-scrollbars', '--mute-audio',
      // Windows lie over each other, and a page that is covered counts as hidden: it then draws nothing and stops its moves.
      '--disable-backgrounding-occluded-windows',
      ...(hosts.length ? [`--host-resolver-rules=${hosts.map(h => `MAP ${h} 127.0.0.1`).join(',')}`] : []),
      ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank',
    ], { stdio: 'ignore', detached: true })
    const file = path.join(b.dir, 'DevToolsActivePort')
    for (let i = 0; i < 200 && !fs.existsSync(file); i++) await wait(50)
    await wait(50)
    b.port = fs.readFileSync(file, 'utf8').split('\n')[0]
    return b
  }

  /** A page with cookies of its own: servers on other ports of this machine would share them. */
  async page(options) {
    if (!this.whole) {
      const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${this.port}/json/version`)).json()
      this.whole = await Page.connect(webSocketDebuggerUrl)
    }
    const { browserContextId } = await this.whole.send('Target.createBrowserContext', { disposeOnDetach: true })
    const { targetId } = await this.whole.send('Target.createTarget', { url: 'about:blank', browserContextId })
    return Page.open(`ws://127.0.0.1:${this.port}/devtools/page/${targetId}`, options)
  }

  async stop() {
    const ended = new Promise(r => this.process.once('exit', r))
    this.process.kill()
    await Promise.race([ended, wait(3000)])
    // Its helpers can outlive it, and go on writing to the folder that is removed next.
    try { process.kill(-this.process.pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH' && e.code !== 'EPERM') throw e }
    fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

export class Page {
  static async open(url, options) {
    const p = await Page.connect(url)
    for (const d of ['Page', 'Runtime', 'Log', 'Network']) await p.send(`${d}.enable`)
    await p.look(options ?? {})
    return p
  }

  static async connect(url) {
    const p = new Page()
    p.waiting = new Map()
    p.next = 1
    /** Everything the console, the page or the network complained about. */
    p.problems = []
    p.loads = 0
    p.socket = new WebSocket(url)
    await new Promise((done, failed) => { p.socket.onopen = done; p.socket.onerror = failed })
    p.socket.onmessage = m => p.hear(JSON.parse(m.data))
    // Without this a test would wait for ever for a page that crashed.
    p.socket.onclose = () => { for (const { failed } of p.waiting.values()) failed(new Error('Chrome closed the page')); p.waiting.clear() }
    return p
  }

  hear(m) {
    if (m.id) {
      const asked = this.waiting.get(m.id)
      if (!asked) return
      const { done, failed } = asked
      this.waiting.delete(m.id)
      if (m.error) failed(new Error(m.error.message)); else done(m.result)
      return
    }
    if (m.method === 'Page.loadEventFired') this.loads++
    if (m.method === 'Runtime.exceptionThrown') this.problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) this.problems.push(m.params.args.map(a => a.value ?? a.description).join(' '))
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') this.problems.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`)
  }

  /** Chrome answers `Page.navigate` only when the server did, so a server that says nothing ends here too. */
  send(method, params = {}) {
    const id = this.next++
    let late
    return new Promise((done, failed) => {
      if (this.socket.readyState !== WebSocket.OPEN) return failed(new Error(`${method}: the page is closed`))
      this.waiting.set(id, { done, failed })
      late = setTimeout(() => { this.waiting.delete(id); failed(new Error(`Chrome gave no answer to ${method} ${params.url ?? ''} in 30 s`)) }, 30_000)
      this.socket.send(JSON.stringify({ id, method, params }))
    }).finally(() => clearTimeout(late))
  }

  /** A headless Chrome says so in its name and counts as a bot. `person` leaves that out. `scale` is dots for each pixel. */
  async look({ width = 1440, height = 900, dark = false, script = true, person = false, scale = width < 600 ? 2 : 1 } = {}) {
    this.width = width
    if (person) await this.send('Network.setUserAgentOverride', { userAgent: (await this.run('navigator.userAgent')).replace('Headless', '') })
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: width < 600 })
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
    await this.send('Emulation.setScriptExecutionDisabled', { value: !script })
  }

  /** Runs `action`, and waits for the page it leads to. */
  async after(action) {
    const before = this.loads
    await action()
    for (let i = 0; i < 200 && this.loads === before; i++) await wait(25)
    if (this.loads === before) throw new Error('no page came')
    // While one page fades into the next, the browser gives clicks to neither.
    await wait(60)
    await this.until(`!document.getAnimations().some(a => a.effect.pseudoElement?.startsWith('::view-transition'))`)
  }

  /** Letters as wide as the widest that readers have: the usual fonts of Linux are far wider than those of a Mac,
      and a little wider than Verdana, which the space between the letters makes up for.
      The policy of the pages forbids styles that are not theirs, but not to a sheet made by script. */
  async wide(on = true) {
    if (this.widened) await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.widened })
    this.widened = undefined
    if (!on) return
    const source = `{ const s = new CSSStyleSheet(); s.replaceSync('html { font-family: Verdana, "DejaVu Sans", sans-serif !important; letter-spacing: .015em }'); document.adoptedStyleSheets = [s] }`
    this.widened = (await this.send('Page.addScriptToEvaluateOnNewDocument', { source })).identifier
  }

  go(url) { return this.after(() => this.send('Page.navigate', { url })) }

  async run(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }

  async until(expression, ms = 5000) {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await this.run(expression)) return
      await wait(40)
    }
    throw new Error(`never true: ${expression}`)
  }

  text(selector) { return this.run(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? null`) }

  async box(selector) {
    const b = await this.run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
    if (!b) throw new Error(`nothing matches ${selector}`)
    return b
  }

  async move(x, y) { await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }) }

  async click(selector) {
    const b = await this.box(selector)
    const at = { x: b.x + b.w / 2, y: b.y + b.h / 2, button: 'left', clickCount: 1 }
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at })
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at })
  }

  async key(key, extra = {}) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: KEYS[key] ?? 0, ...(key === 'Enter' ? { text: '\r' } : {}), ...extra })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: KEYS[key] ?? 0, ...extra })
  }

  type(text) { return this.send('Input.insertText', { text }) }

  async fill(selector, text) {
    await this.run(`document.querySelector(${JSON.stringify(selector)}).focus()`)
    await this.type(text)
  }

  /** The whole page, however long. */
  async shot(file, { full = true } = {}) {
    const { cssContentSize: size } = await this.send('Page.getLayoutMetrics')
    const clip = full ? { x: 0, y: 0, width: this.width, height: Math.min(size.height, 6000), scale: 1 } : undefined
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, clip })
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
  }

  close() { this.socket.close() }
}

const KEYS = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32 }
