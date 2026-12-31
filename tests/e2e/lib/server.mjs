// Starts the real program on a free port with its own data folder, and stops it again.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

export const BIN = process.env.BLOODHOG_BIN
if (!BIN || !fs.existsSync(BIN)) throw new Error('set BLOODHOG_BIN to the program to test, or run scripts/e2e.sh')

export const OWNER = 'owner@example.com'
export const PASSWORD = 'correct horse battery'
export const SETUP = 'setup-token-of-the-e2e-tests'

export const wait = ms => new Promise(r => setTimeout(r, ms))

export function tempFolder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bloodhog-e2e-'))
}

export function freePort() {
  return new Promise((done, failed) => {
    const s = net.createServer().on('error', failed)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) })
  })
}

// Only what the program needs, so settings of the person who runs the tests change nothing.
export const plainEnv = extra => ({ PATH: process.env.PATH, HOME: '/nonexistent', TZ: 'UTC', ...extra })

/** Runs the program to its end. `input` goes to stdin. */
export function run(args, { env = {}, input = '' } = {}) {
  return new Promise((done, failed) => {
    const p = spawn(BIN, args, { env: plainEnv(env) })
    let out = '', err = ''
    p.stdout.on('data', b => { out += b })
    p.stderr.on('data', b => { err += b })
    p.on('error', failed)
    p.on('close', code => done({ code, out, err }))
    p.stdin.on('error', () => {})
    p.stdin.end(input)
  })
}

export class Server {
  constructor(folder, env) {
    this.folder = folder
    this.data = path.join(folder, 'data')
    this.env = env
    this.log = ''
  }

  static async start({ folder = tempFolder(), env = {}, normalLimits = false } = {}) {
    const s = new Server(folder, env)
    s.normalLimits = normalLimits
    await s.boot()
    return s
  }

  async boot() {
    this.port ??= await freePort()
    this.url = `http://127.0.0.1:${this.port}`
    const limits = this.normalLimits ? {} : { BLOODHOG_IP_PER_SEC: '100000', BLOODHOG_IP_BURST: '100000', BLOODHOG_KEY_PER_SEC: '100000', BLOODHOG_KEY_BURST: '100000' }
    this.child = spawn(BIN, ['serve', '--local', '--port', String(this.port), '--data', this.data], {
      env: plainEnv({ BLOODHOG_SETUP_TOKEN: SETUP, ...limits, ...this.env }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const note = b => { this.log += b }
    this.child.stdout.on('data', note)
    this.child.stderr.on('data', note)
    this.ended = new Promise(r => this.child.on('exit', (code, signal) => r({ code, signal })))
    let over = false
    this.ended.then(() => { over = true })
    for (let i = 0; i < 300; i++) {
      if (over) throw new Error(`the server ended at start:\n${this.log}`)
      const r = await fetch(`${this.url}/readyz`).catch(() => null)
      if (r?.status === 200) return
      await wait(50)
    }
    throw new Error(`the server did not get ready in 15 s:\n${this.log}`)
  }

  async stop(signal = 'SIGTERM') {
    this.child.kill(signal)
    return this.ended
  }

  async remove() {
    if (this.child.exitCode === null && this.child.signalCode === null) await this.stop('SIGKILL')
    fs.rmSync(this.folder, { recursive: true, force: true })
  }

  post(where, body, headers = {}) {
    return fetch(this.url + where, { method: 'POST', body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
  }

  /** Creates the first user through the CLI and leaves a token with every scope in `this.token`. */
  async login() {
    this.config = path.join(this.folder, 'config')
    const say = async (args, lines) => {
      const r = await this.cli(args, { input: lines.map(l => l + '\n').join('') })
      if (r.code !== 0) throw new Error(`${args[0]} failed: ${r.err}`)
    }
    await say(['login', this.url, '--setup', '--email', OWNER], [SETUP, PASSWORD])
    // Nobody can read about single people without having asked for it, not even the owner.
    await say(['members', 'set', OWNER, '--as', OWNER, '--grant', 'persons:read'], [PASSWORD])
    await say(['login', this.url, '--email', OWNER], [PASSWORD])
    this.token = JSON.parse(fs.readFileSync(path.join(this.config, 'config.json'), 'utf8')).token
  }

  /** The CLI as a person who has logged in. */
  cli(args, options = {}) {
    return run(args, { ...options, env: { BLOODHOG_CONFIG_DIR: this.config, ...options.env } })
  }

  /** An operation over REST. Fails when it is refused. */
  async op(name, args = {}, token = this.token) {
    const r = await this.post(`/api/v1/${name}`, args, { authorization: `Bearer ${token}` })
    const body = await r.text()
    if (r.status !== 200) throw Object.assign(new Error(`${name} answered ${r.status}: ${body}`), { status: r.status, body })
    return JSON.parse(body)
  }

  /** Creates a site and returns its public prod key. */
  async site(slug, settings = {}) {
    const made = await this.op('sites_write', { action: 'create', site: slug, ...settings })
    return made.rows.find(r => r[0] === 'prod public key')[1]
  }

  async secretKey(slug) {
    const args = { action: 'rotate_key', site: slug, key: 'secret' }
    const preview = await this.op('sites_write', args)
    const confirm = /confirm=(\S+)/.exec(preview.notes.join(' '))[1]
    return (await this.op('sites_write', { ...args, confirm })).rows[0][0]
  }
}
