// Starts the program of the website for the tests.
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'

export const DIR = path.resolve(import.meta.dirname, '../../site')
export const BIN = process.env.BLOODHOG_SITE_BIN

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })

/** Starts the program and waits until it listens. */
export async function start(dir = DIR) {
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
