// Shared transport for server JavaScript and the optional browser counter methods. The Blood
// service makes every decision. No rollout rules, identities or results are put in the stream.
const off = () => ({ value: false, payload: null, available: false })
const noop = () => {}
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

export function createFlagClient(host, token, { onError = noop, onExposure = noop, onMissing = noop, beforeApply = noop } = {}) {
  if (!/^bhp_[A-Za-z0-9_-]{43}$/.test(token)) throw Error('A public Bloodhog environment key is required')
  const base = new URL(host.endsWith('/') ? host : host + '/')
  const route = path => new URL('flags/' + path, base).href
  const address = path => route(path + '/?token=' + encodeURIComponent(token))
  const options = { credentials: 'omit', mode: 'cors', referrerPolicy: 'origin', cache: 'no-store', redirect: 'error' }
  const watching = new Set(), observers = new Set()
  const pending = new Map()
  const requests = new Set()
  let closed = false, paused = false, channel, retry, failures = 0, revision, generation = 0
  const report = error => { try { onError(error) } catch {} }
  const invoke = (fn, ...args) => {
    try { Promise.resolve(fn(...args)).catch(report) } catch (e) { report(e) }
  }

  // A single short POST evaluates all keys requested in the same turn with the same context.
  // Never combine two users' contexts, even when the process shares one connection to bloodhog.
  const ask = (key, context) => new Promise(resolve => {
    if (closed || typeof key !== 'string' || !key) return resolve(off())
    let json
    try { json = JSON.stringify(typeof context === 'function' ? context() : context || {}) }
    catch (e) { report(e) }
    if (!json || json.length > 65536 || json === 'null') return resolve(off())
    if (!pending.size) queueMicrotask(flush)
    if (!pending.has(json)) pending.set(json, [])
    pending.get(json).push({ key, resolve })
  })

  function flush() {
    for (const [json, rows] of pending) {
      const keys = [...new Set(rows.map(x => x.key))]
      for (let i = 0; i < keys.length; i += 250) {
        const slice = keys.slice(i, i + 250)
        const group = keys.length <= 250 ? rows : rows.filter(x => slice.includes(x.key))
        evaluate(json, slice, group, generation)
      }
    }
    pending.clear()
  }

  async function evaluate(json, keys, rows, turn) {
    const ctrl = new AbortController()
    requests.add(ctrl)
    let delay
    const timeout = setTimeout(() => ctrl.abort(), 4500)
    try {
      const body = JSON.stringify({ ...JSON.parse(json), token, flag_keys: keys })
      const response = await fetch(route('?v=2'), { ...options, method: 'POST', signal: ctrl.signal, body })
      if (!response.ok) {
        delay = Math.min(60, Math.max(1, +response.headers.get('Retry-After') || 5))
        throw Error('Flag evaluation returned ' + response.status)
      }
      const data = await response.json()
      if (!closed && generation === turn) beforeApply()
      if (closed || generation !== turn) return
      if (typeof data.bloodhogRevision !== 'string' || !data.featureFlags || data.errorsWhileComputingFlags) throw Error('Invalid flag response')
      for (const { key, resolve } of rows) {
        const stamp = data.bloodhogRevision
        if (!own(data.featureFlags, key)) { resolve({ ...off(), revision: stamp }); continue }
        const value = data.featureFlags[key]
        if (typeof value !== 'boolean' && typeof value !== 'string') continue
        const raw = data.featureFlagPayloads || {}
        const payload = own(raw, key) ? JSON.parse(raw[key]) : null
        resolve({ value, payload, revision: stamp, available: true, version: data.flags?.[key]?.metadata?.version, requestId: data.requestId })
      }
    } catch (e) {
      if (generation === turn && !closed) report(e)
    } finally {
      clearTimeout(timeout)
      requests.delete(ctrl)
      // Resolving twice is harmless. Any key without a valid answer falls back to off.
      for (const row of rows) row.resolve({ ...off(), delay })
    }
  }

  async function get(key, context) {
    const turn = generation
    const result = await ask(key, context)
    if (turn !== generation || closed) return off()
    invoke(result.available ? onExposure : onMissing, key, result)
    return result
  }

  const deliver = (entry, result) => {
    const { value, payload } = result
    const signature = JSON.stringify([value, payload])
    invoke(result.available ? onExposure : onMissing, entry.key, result)
    if (entry.last !== signature) {
      entry.last = signature
      invoke(entry.callback, value, payload)
    }
  }

  async function update(entry) {
    if (paused || !watching.has(entry)) return
    const ticket = ++entry.ticket
    const expected = revision
    if (expected === '') { entry.revision = ''; entry.waiting = false; return deliver(entry, off()) }
    const result = await ask(entry.key, entry.context)
    if (paused || ticket !== entry.ticket || !watching.has(entry)) return
    // A subscription may start during a commit. Compare its first evaluation with the opening
    // message even when they arrive out of order. Subsequent messages invalidate older tickets.
    if (expected === undefined && revision && result.revision && result.revision !== revision) return update(entry)
    entry.revision = result.revision
    entry.waiting = false
    deliver(entry, result)
    if (!result.revision && !entry.retry) {
      entry.retry = setTimeout(() => { entry.retry = 0; update(entry) }, 1000 * ((result.delay || 5) + Math.random()))
    } else if (result.revision) {
      clearTimeout(entry.retry)
      entry.retry = 0
    }
  }

  function announce(data) {
    const next = data.revision
    if (typeof next !== 'string' || next.length > 128) throw Error('Invalid flag revision')
    const first = revision === undefined
    const changed = next !== revision
    revision = next
    if (changed) for (const callback of observers) invoke(callback, next)
    for (const e of watching) {
      // Coalesce new revisions during a server-directed wait. The retry reads the newest value.
      if (next && (e.retry || first && e.waiting)) continue
      if (e.revision !== next || (!first && changed)) update(e)
    }
  }

  const interested = () => watching.size + observers.size
  const active = () => !paused && !closed && interested() > 0
  const disconnect = () => {
    clearTimeout(retry)
    channel?.abort()
    channel = undefined
    revision = undefined
  }

  // One stream per client. Standard fetch also works on Node without an EventSource library.
  // A bounded read deadline detects proxies which accept the request but never flush it.
  async function connect() {
    if (!active() || channel) return
    const ctrl = channel = new AbortController()
    const alive = () => active() && channel === ctrl
    let timeout
    const arm = ms => { clearTimeout(timeout); timeout = setTimeout(() => ctrl.abort(), ms) }
    try {
      arm(5000)
      const r = await fetch(address('live'), { ...options, headers: { accept: 'text/event-stream' }, signal: ctrl.signal })
      if (!r.ok || !r.headers.get('content-type')?.includes('text/event-stream')) throw Error('Flag stream unavailable')
      const reader = r.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (alive()) {
        const { done, value } = await reader.read()
        if (!alive()) return
        if (done) break
        arm(38000)
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop()
        if (buffer.length > 1024) throw Error('Invalid flag message')
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          announce(JSON.parse(line.slice(5)))
          failures = 0
        }
      }
    } catch (e) {
      if (alive()) report(e)
    } finally {
      clearTimeout(timeout)
      ctrl.abort()
      if (alive()) {
        channel = undefined
        failures = Math.min(failures + 1, 6)
        poll(Date.now() + Math.min(60000, 1000 * 2 ** failures) * (1 + Math.random() / 4))
      }
    }
  }

  // While the stream is unavailable only check the small public revision, with jitter.
  async function poll(until) {
    if (!active() || channel) return
    const ctrl = channel = new AbortController()
    const timeout = setTimeout(() => ctrl.abort(), 4500)
    try {
      const r = await fetch(address('revision'), { ...options, signal: ctrl.signal })
      if (r.ok) {
        const data = await r.json()
        if (channel === ctrl) announce(data)
      } else if (channel === ctrl) announce({ revision: '' })
    } catch (e) {
      if (channel === ctrl) { announce({ revision: '' }); report(e) }
    } finally {
      clearTimeout(timeout)
      if (channel === ctrl && active()) {
        channel = undefined
        const left = until - Date.now()
        retry = setTimeout(left <= 5000 ? connect : () => poll(until), Math.max(250, Math.min(left, 4000 + Math.random() * 1000)))
      }
    }
  }

  function watch(key, context, callback) {
    if (closed || typeof callback !== 'function') return noop
    const entry = { key, context, callback, ticket: 0, waiting: true }
    watching.add(entry)
    update(entry)
    if (!channel && interested() === 1) connect()
    return () => {
      clearTimeout(entry.retry)
      if (watching.delete(entry) && !interested()) disconnect()
    }
  }

  // Existing SDKs can keep their evaluation context and use this for invalidation only.
  function onRevision(callback) {
    if (closed || typeof callback !== 'function') return noop
    observers.add(callback)
    if (revision !== undefined) invoke(callback, revision)
    if (!channel && interested() === 1) connect()
    return () => { if (observers.delete(callback) && !interested()) disconnect() }
  }

  // Identity changes, page suspension and logout invalidate every earlier in-flight decision.
  function cancel() {
    generation++
    for (const p of requests) p.abort()
    for (const rows of pending.values()) for (const row of rows) row.resolve(off())
    pending.clear()
    for (const e of watching) { e.ticket++; clearTimeout(e.retry); e.retry = 0 }
  }
  function refresh(reset = false) {
    cancel()
    for (const e of watching) {
      // Drop a prior player's displayed decision before starting the next network request.
      if (reset && e.last) deliver(e, off())
      update(e)
    }
  }
  function pause() { paused = true; disconnect(); cancel() }
  function resume() { if (paused && !closed) { paused = false; refresh(); connect() } }
  function close() { closed = true; pause(); watching.clear(); observers.clear() }
  return { get, watch, onRevision, refresh, pause, resume, close }
}

// The counter pays for exposure deduplication and the in-memory outcome list only after its
// first flag check. The outcome list holds no payload, targeting properties or request IDs.
export function counterFlags(host, token, beforeApply, allowed, put) {
  const seen = new Map()
  const client = createFlagClient(host, token, {
    beforeApply,
    onMissing: key => seen.delete(key),
    onExposure(key, { value, version, requestId }) {
      if (!allowed()) return
      const last = seen.get(key)
      if (last && last.version === version && last.value === value) return
      seen.delete(key)
      if (seen.size >= 250) seen.delete(seen.keys().next().value)
      seen.set(key, { version, value })
      put('$feature_flag_called', {
        $feature_flag: key, $feature_flag_response: value,
        $feature_flag_request_id: requestId, $feature_flag_version: version,
      })
    },
  })
  return {
    ...client,
    refresh(reset) {
      if (reset) seen.clear()
      client.refresh(reset)
    },
    attach(props) {
      if (allowed()) for (const [key, result] of [...seen].slice(-16)) props['$feature/' + key] = result.value
    },
  }
}
