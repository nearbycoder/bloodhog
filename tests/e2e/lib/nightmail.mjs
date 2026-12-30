// A mail service that behaves like the documented API of Nightmail, on this machine. No mail leaves it.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { wait } from './server.mjs'

export const KEY = 'nm_made-up-key-of-the-e2e-tests'
export const FROM = 'bloodhog <hello@example.com>'

export const fault = (code, message, retryable = false) => ({ error: { code, message, requestId: 'req_1', retryable } })

export class Nightmail {
  /** Everything that was asked: `{ key, auth, body }`. */
  asked = []
  /** What was taken, once per Idempotency-Key. */
  taken = new Map()
  /** The next answers, in order: `{ status, body, headers, after }`, or what makes it of the mail, `'cut'` ends the connection, `'half'` in the middle of an answer. */
  next = []

  static async start(options = {}) {
    const n = new Nightmail()
    const on = (req, res) => n.answer(req, res).catch(() => res.destroy())
    n.server = options.cert ? https.createServer(options.cert, on) : http.createServer(on)
    await new Promise(r => n.server.listen(0, '127.0.0.1', r))
    n.url = `${options.cert ? 'https' : 'http'}://127.0.0.1:${n.server.address().port}`
    return n
  }

  async answer(req, res) {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const say = (status, body, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body))
    if (req.method !== 'POST' || req.url !== '/v1/emails/send') {
      this.asked.push({ path: req.url })
      return say(404, fault('NOT_FOUND', 'No such route.'))
    }
    const raw = Buffer.concat(chunks).toString()
    const ask = { key: req.headers['idempotency-key'], auth: req.headers.authorization, body: JSON.parse(raw), at: Date.now() }
    this.asked.push(ask)
    let plan = this.next.shift()
    if (typeof plan === 'function') plan = plan(ask.body)
    if (plan === 'cut') return res.destroy()
    if (plan === 'half') {
      res.writeHead(202, { 'content-type': 'application/json', 'content-length': '500' })
      res.write('{"id":')
      return setTimeout(() => res.destroy(), 50)
    }
    if (plan) {
      if (plan.after) await wait(plan.after)
      return say(plan.status, plan.body ?? '', plan.headers)
    }
    if (ask.auth !== `Bearer ${KEY}`) return say(401, fault('AUTH_INVALID', 'The API key is not valid.'))
    const before = this.taken.get(ask.key)
    if (before && before.raw !== raw) return say(409, fault('IDEMPOTENCY_CONFLICT', 'This key was used with another body.'))
    if (!before) this.taken.set(ask.key, { raw, body: ask.body, id: `email_${this.taken.size + 1}` })
    say(202, { id: this.taken.get(ask.key).id, status: 'queued' })
  }

  /** Waits until `count` requests came. */
  async came(count) {
    for (let i = 0; this.asked.length < count; i++) {
      if (i > 400) throw new Error(`${this.asked.length} of ${count} requests came in 20 s`)
      await wait(50)
    }
  }

  /** The mails that were taken, oldest first. */
  get mails() { return [...this.taken.values()].map(t => t.body) }

  async mail(test, ms = 20_000) {
    for (let i = 0; i < ms / 50; i++) {
      const m = this.mails.findLast(test)
      if (m) return m
      await wait(50)
    }
    throw new Error(`no such mail came. What came: ${this.mails.map(m => `${m.to}: ${m.subject}`).join(', ') || 'nothing'}`)
  }

  stop() {
    this.server.closeAllConnections()
    return new Promise(r => this.server.close(r))
  }
}

/** A certificate for this machine that is fine but for one thing: no authority signed it. */
export function ownCertificate(folder) {
  const key = path.join(folder, 'own.key'), cert = path.join(folder, 'own.pem'), rules = path.join(folder, 'own.cnf')
  fs.writeFileSync(rules, [
    '[req]', 'prompt=no', 'distinguished_name=who', 'x509_extensions=ext', '[who]', 'CN=127.0.0.1',
    '[ext]', 'subjectAltName=IP:127.0.0.1', 'basicConstraints=CA:FALSE', 'keyUsage=digitalSignature', 'extendedKeyUsage=serverAuth', '',
  ].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-config', rules, '-keyout', key, '-out', cert, '-days', '2'], { stdio: 'ignore' })
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) }
}
