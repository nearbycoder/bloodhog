// The requests a real posthog-js in a real browser sent, from pkg/wire's fixtures. The key and the
// clock are replaced and the body is packed again the way it was.
import fs from 'node:fs'
import http from 'node:http'
import zlib from 'node:zlib'

const FILE = new URL('../../../pkg/wire/sdk_bodies_tests.blood', import.meta.url)
const RECORDED_KEY = 'pk_shop_prod'

function unpack(body) {
  if (body[0] === 0x1f) return { how: 'gzip', json: zlib.gunzipSync(body).toString() }
  return { how: 'plain', json: body.toString() }
}

/** Requests of one SDK: `{path, query, headers, body, events}`, moved in time so that the last event was `ago` ms before now. */
export function recorded(sdk, key, ago = 60_000) {
  const all = []
  for (const line of fs.readFileSync(FILE, 'utf8').split('\n')) {
    if (!line.startsWith('    Recorded {')) continue
    const f = Object.fromEntries([...line.matchAll(/(\w+): ("(?:[^"\\]|\\.)*")/g)].map(m => [m[1], JSON.parse(m[2].replaceAll('$$', '$'))]))
    if (f.sdk === sdk) all.push({ ...f, ...unpack(Buffer.from(f.body, 'base64')) })
  }
  if (!all.length) throw new Error(`no recording of ${sdk}`)
  const stamp = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g
  const last = Math.max(...all.flatMap(r => r.json.match(stamp) ?? []).map(t => Date.parse(t)))
  const shift = Date.now() - ago - last
  return all.map(r => {
    const json = r.json.replaceAll(RECORDED_KEY, key).replace(stamp, t => new Date(Date.parse(t) + shift).toISOString())
      .replace(/"sent_at":"[^"]+"/, `"sent_at":"${new Date().toISOString()}"`)
    const parsed = JSON.parse(json)
    return {
      path: r.path,
      query: r.query,
      headers: { 'content-type': 'text/plain', origin: r.origin, 'user-agent': r.user_agent },
      body: r.how === 'gzip' ? zlib.gzipSync(json) : Buffer.from(json),
      events: r.path.startsWith('/flags') ? [] : parsed.batch ?? [parsed],
    }
  })
}

/** With node:http, because fetch does not let a program choose `origin`. */
export function replay(server, r) {
  return new Promise((done, failed) => {
    const req = http.request(`${server.url}${r.path}${r.query ? `?${r.query}` : ''}`, { method: 'POST', headers: { ...r.headers, 'content-length': r.body.length } }, res => {
      let said = ''
      res.on('data', b => { said += b })
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, said }))
    })
    req.on('error', failed)
    req.end(r.body)
  })
}
