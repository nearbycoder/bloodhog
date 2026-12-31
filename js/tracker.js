// The browser counter, served as /t.js?k=KEY.
//
// The server knows the key when it answers, so it sends one of two programs built from this file and
// calls it with the site's settings. There is no moment when a page runs the counter and does not know
// its id mode. In views mode the program has no code that could store or identify anything: `VIEWS` is
// true there and the build removes the rest.
//
// settings: { k: key, m: 'cookieless' | 'consent' | 'persistent' | 'views', g: [link targets of goals] }
(settings => {
  const win = window, doc = document, loc = location, key = settings.k
  const early = win.bloodhog
  if (early && early.capture) return

  // Nothing in here may ever break the page.
  const safe = fn => (...args) => { try { return fn(...args) } catch { /* the page matters more */ } }

  safe(() => {
    // Loaded by `import` it has no element of its own: the one that names it has the options, if any, and
    // the first address in a stack is that of this file.
    const tag = doc.currentScript || [...doc.scripts].find(s => (s.src + s.text).includes('k=' + key)) || doc.createElement('script')
    const base = new URL('.', tag.src || /https?:[^\s)]+/.exec(Error().stack)[0]).href
    const options = tag.dataset
    const manual = 'manual' in options, hashRoutes = 'hash' in options
    // A site that counts views only has to ask for time.
    const timed = !VIEWS || 'time' in options

    const nothing = () => {}
    const api = VIEWS ? { identify: nothing, reset: nothing, group: nothing, consent: nothing, error: nothing } : {}
    const listen = (on, names, fn) => names.split(' ').forEach(n => on.addEventListener(n, safe(fn), { capture: true, passive: true }))
    // `crypto.randomUUID` does not exist on pages without https.
    const uuid = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16))

    // ---- sending. Events wait as JSON, so one that cannot be written never holds up the others.

    const MAX_WAITING = 200, MAX_BATCH = 50, MAX_CHARS = 20000
    // The browser lets requests that outlive the page carry 64 KiB together.
    const MAX_FLYING = 60000
    let queue = [], flights = [], flying = 0, timer = 0, delay = 0, dead = false

    const wait = ms => {
      clearTimeout(timer)
      timer = setTimeout(safe(send), ms)
    }

    // An event is forgotten only when the server has answered.
    const send = () => {
      clearTimeout(timer)
      timer = 0
      if (!VIEWS && queue.length) recall()
      if (dead) queue = []
      const batch = []
      for (let chars = 0; queue.length && batch.length < MAX_BATCH; batch.push(queue.shift())) {
        chars += queue[0].length
        if (batch.length && chars > MAX_CHARS) break
      }
      if (!batch.length) return
      const body = '{"api_key":' + JSON.stringify(key) + ',"sent_at":"' + new Date().toISOString() + '","batch":[' + batch + ']}'
      const size = new TextEncoder().encode(body).length
      flying += size
      flights.push(batch)
      const landed = () => {
        flying -= size
        flights = flights.filter(b => b !== batch)
      }
      // The same ids go out again, so an answer that got lost does not make anything count twice.
      const again = seconds => {
        // Withdrawing consent also forgets batches that have not yet failed.
        if (!VIEWS && !flights.includes(batch)) return landed()
        landed()
        queue = batch.concat(queue).slice(-MAX_WAITING)
        delay = Math.min(delay * 2 || 2000, 300000)
        wait(Math.max(delay * (1 + Math.random() / 4), seconds * 1000))
      }
      new Promise(sent => sent(fetch(base + 'i', { method: 'POST', body, keepalive: flying < MAX_FLYING, credentials: 'omit', referrerPolicy: 'no-referrer' }))).then(r => {
        if (r.status === 429 || r.status >= 500) return again(+r.headers.get('retry-after') || 0)
        landed()
        delay = 0
        // An unknown key stays unknown.
        if (r.status === 401) dead = true
        if (!VIEWS && saved) save()
        if (queue.length) send()
      }, () => again(0))
    }

    // `now` is for events that a navigation may follow.
    const put = (name, props, now) => {
      const e = { event: name, uuid: uuid(), timestamp: new Date().toISOString(), view_id: view, release: options.release, properties: { ...props, $current_url: url, $referrer: from, $lib: 'bloodhog' } }
      if (!VIEWS) sign(e, name[0] === '$' && name !== '$pageview')
      queue.push(JSON.stringify(e))
      queue = queue.slice(-MAX_WAITING)
      // While the server is away only the timer tries again. A prerendered page may never be seen.
      if (delay || doc.prerendering) return
      if (now) send()
      else if (!timer) wait(1000)
    }

    // The page's own policy forbids the server: every further try would only fill its error log.
    listen(doc, 'securitypolicyviolation', e => { if (e.disposition === 'enforce' && base.startsWith(new URL(e.blockedURI).origin)) dead = true })
    listen(win, 'online', () => {
      delay = 0
      send()
    })

    // ---- who. Without consent everything here stays in memory.

    let me = {}, saved = false, sign, save, recall
    if (!VIEWS) {
      const mode = settings.m, name = 'bh_' + key, list = name + '_' + uuid()
      const optedOut = navigator.globalPrivacyControl || navigator.doNotTrack === '1'
      // `me.yes` is what the visitor said, if anything.
      const mayStore = () => mode !== 'cookieless' && (me.yes === true || (mode === 'persistent' && me.yes !== false && !optedOut))
      // Remember only successful storage operations. A read of unchanged storage must never
      // switch us back to the previous account.
      let kept = null
      const drop = safe(item => {
        localStorage.removeItem(item)
        if (item === name) kept = null
      })
      const store = safe((item, value) => {
        const text = JSON.stringify(value)
        localStorage.setItem(item, text)
        if (item === name) kept = text
        return true
      })
      const keep = (denied = false) => {
        if (!denied && !mayStore()) return
        delete me.local
        if (store(name, me)) return
        // Quota can reject a long player ID. Keep consent revocable from other tabs without
        // saving the player or replacing this tab's in-memory identity with an anonymous visit.
        if (!denied && store(name, { yes: me.yes, grant: me.grant, local: true })) return
        drop(name)
        if (mode === 'consent') {
          // Even the minimal grant could not be shared or revoked. Stay anonymous until a
          // later consent call succeeds.
          me = { yes: false }
          revoke()
          changed(true)
        }
      }
      // A different tab's write can be visible before its storage event. Whichever operation notices
      // it first must invalidate private state before signing an event or accepting a flag response.
      const read = safe(() => localStorage.getItem(name))
      const parse = safe(JSON.parse)
      recall = safe(() => {
        if (mode === 'cookieless') return
        const text = read()
        if (text === kept) return
        const old = me
        // Unchanged, empty storage returned above. A grant that disappeared in another tab
        // is a refusal, just like consent(false) here.
        me = parse(text)
        if (!me || me.constructor !== Object) me = { yes: false }
        // A site that now requires consent can have a previous persistent record without a grant.
        if (!mayStore()) me = { yes: me.yes }
        kept = text
        // A withdrawal followed by an immediate new grant can look like yes → yes.
        const grant = me.grant !== old.grant
        const different = grant || me.id !== old.id || me.user !== old.user || me.yes !== old.yes
        if (!text || grant || !mayStore()) revoke()
        if (different || JSON.stringify(me.groups) !== JSON.stringify(old.groups)) changed(different)
      })
      const ours = safe(() => Object.keys(localStorage).filter(k => k.startsWith(name)))
      const forget = () => {
        (ours() || []).forEach(drop)
        me = { yes: me.yes }
      }

      // Optional diagnostic replay. Keep only coarse actions in this page's memory. Never copy a
      // key, text, element, URL or field. No extra requests, and nothing is attached until an error.
      let trail, record
      const revoke = () => {
        queue = []
        flights = []
      }
      const clock = () => Math.round(performance.now() / 100) * 100
      if (!optedOut && mode !== 'cookieless' && (options.replay === '' || options.replay === 'true')) {
        trail = []
        record = (...step) => {
          if (!mayStore()) return
          const now = clock()
          trail.push([now, ...step])
          while (trail.length > 24 || now - trail[0][0] > 60000) trail.shift()
        }
        const grid = (n, range) => Math.min(100, Math.max(0, Math.round(n * 20 / (range || 1)) * 5))
        listen(win, 'click', e => {
          if (!e.isTrusted || !e.detail || !mayStore()) return
          if (nearest(e, n => n.matches('form,input,textarea,select,label,button[form],[contenteditable],[data-bh-private]'))) return
          if (nearest(e, n => n.matches('a,button,canvas,[role=button]'))) record('click', grid(e.clientX, innerWidth), grid(e.clientY, innerHeight))
        })
        let scrolled = -500
        listen(doc, 'scroll', e => {
          if (e.target !== doc || !mayStore() || clock() - scrolled < 500) return
          scrolled = clock()
          record('scroll', grid(scrollY, doc.documentElement.scrollHeight - innerHeight))
        })
        listen(doc, 'visibilitychange', () => record(doc.hidden ? 'hidden' : 'visible'))
      }

      listen(win, 'storage', e => {
        if (!e.key || e.key === name) recall()
      })

      sign = (e, passive) => {
        recall()
        if (mayStore()) {
          const now = Date.now()
          const over = !(now - me.last < 1800000 && now - me.start < 86400000)
          // Leaving a page hours later is not a new visit.
          const fresh = !me.visit || (over && !passive)
          me.id = me.id || uuid()
          if (fresh) {
            me.visit = uuid()
            me.start = now
          }
          if (fresh || (!over && now - me.last > 5000)) {
            me.last = now
            if (!me.local) keep()
          }
          e.device_id = me.id
          e.distinct_id = me.user || me.id
          e.session_id = me.visit
          if (me.user) e.properties.$is_identified = true
          e.groups = me.groups
        }
        e.consent = me.yes
        if (record && e.event === '$pageview') record('navigate')
        if (e.event === '$exception') {
          delete e.properties.$exception_replay
          if (client) client.attach(e.properties)
          if (trail && mayStore()) {
            const now = clock()
            const steps = trail.filter(s => now - s[0] <= 60000).map(([t, ...action]) => [now - t, ...action])
            if (steps.length) e.properties.$exception_replay = steps
          }
        }
      }

      // What has no answer when the page goes away waits in storage for the next page. Each page has a
      // list of its own, because tabs would overwrite each other's.
      save = () => {
        recall()
        const left = [].concat(...flights, queue)
        saved = mayStore() && left.length > 0
        // The exception can be retried from the next page, its action history cannot.
        if (saved) store(list, { grant: me.grant, at: Date.now(), left: left.map(s => {
          if (!s.includes('"$exception_replay"')) return s
          const e = JSON.parse(s)
          delete e.properties.$exception_replay
          return JSON.stringify(e)
        }) })
        else if (mayStore()) drop(list)
      }
      const adopt = safe(() => {
        for (const item of ours()) {
          if (item === name || item === list) continue
          const old = parse(localStorage.getItem(item))
          drop(item)
          if (old && old.grant === me.grant && Date.now() - old.at < 604800000) queue = old.left.concat(queue).slice(-MAX_WAITING)
        }
      })

      // Load the shared flag transport only on the first use. One stream per active tab.
      // Nothing from the supplied targeting properties goes into analytics events or storage.
      let client, loading, identity = 0, imports = 0
      const changed = (reset = false) => {
        if (reset) {
          identity++
          if (trail) trail.length = 0
        }
        if (client) client.refresh(reset)
      }
      const allowed = () => !dead && !optedOut && mayStore()
      const loadFlags = () => {
        if (dead || doc.prerendering) return
        // Browsers can remember a failed module import for the lifetime of the document.
        if (!loading) loading = import(base + 'flags.js' + (imports ? '?retry=' + imports : '')).then(m => {
          client = m.counterFlags(base, key, recall, allowed, put)
          if (doc.hidden) client.pause()
          return client
        }).catch(() => { imports++; loading = undefined })
        return loading
      }
      const facts = (person_properties, group_properties) => {
        recall()
        // A team's plan cannot travel with its player to a different team. Group assignments
        // replace the object, so this snapshot stays associated with the original properties.
        const who = identity, groups = me.groups || {}
        return () => {
          if (dead || doc.prerendering) return null
          if (!allowed()) return { consent: false }
          const e = { properties: {} }
          sign(e, true)
          if (!allowed()) return { consent: false }
          return {
            distinct_id: e.distinct_id, device_id: e.device_id, groups: e.groups,
            person_properties: who === identity ? person_properties : undefined,
            group_properties: who === identity && group_properties && e.groups ?
              Object.fromEntries(Object.entries(group_properties).filter(([k]) => groups[k] && groups[k] === e.groups[k])) : undefined,
          }
        }
      }
      const checkFlag = async (flag, person, groups, part, fallback) => {
        const context = facts(person, groups), start = identity
        const c = await loadFlags()
        if (!c || start !== identity) return fallback
        const result = await c.get(flag, context)
        return start === identity ? result[part] : fallback
      }
      api.flag = (flag, person, groups) => checkFlag(flag, person, groups, 'value', false)
      api.flagPayload = (flag, person, groups) => checkFlag(flag, person, groups, 'payload', null)
      api.watchFlag = (flag, fn, person, groups) => {
        let stop = nothing, cancelled = false, failed = false
        const context = facts(person, groups)
        const start = async () => {
          if (cancelled) return
          const c = await loadFlags()
          if (cancelled) return
          if (c) stop = c.watch(flag, context, (v, p) => {
            const same = failed && v === false && p === null
            failed = false
            if (!same) return fn(v, p)
          })
          else {
            if (!failed) safe(fn)(false, null)
            failed = true
            if (dead || cancelled) return
            const timer = setTimeout(start, Math.min(30000, 1000 * 2 ** imports))
            stop = () => clearTimeout(timer)
          }
        }
        if (doc.prerendering) doc.addEventListener('prerenderingchange', start, { once: true })
        else start()
        return () => { cancelled = true; stop() }
      }
      api.refreshFlags = () => changed()
      listen(win, 'pagehide', () => { if (client) client.pause() })
      listen(win, 'pageshow online', () => { if (client && !doc.hidden) client.resume() })
      listen(doc, 'visibilitychange', () => { if (client) doc.hidden ? client.pause() : client.resume() })

      api.identify = (id, set) => {
        if (id == null || id === '') return
        recall()
        if (!mayStore()) return
        if (me.user === String(id) && !set) return
        const different = !!me.user && me.user !== String(id)
        if (different) me = { yes: me.yes, grant: me.grant }
        me.user = String(id)
        keep()
        if (!mayStore()) return
        put('$identify', { $anon_distinct_id: me.id, $set: set }, true)
        changed(different)
      }
      // After a logout the next person on this browser is somebody else.
      api.reset = () => {
        recall()
        send()
        me = { yes: me.yes, grant: me.grant }
        if (mayStore()) keep()
        else if (me.yes !== false) forget()
        changed(true)
      }
      api.group = (type, id) => {
        recall()
        if (!mayStore()) return
        me.groups = { ...me.groups, [type]: String(id) }
        keep()
        changed()
      }
      api.consent = yes => {
        recall()
        if (yes === true && !me.yes) me.grant = uuid()
        me.yes = yes === true
        if (me.yes) { keep(); return changed() }
        // What waits was signed with ids this visitor does not want.
        revoke()
        forget()
        // Without this note the next page would not know about the no, and make an id.
        if (mode === 'persistent') keep(true)
        changed(true)
      }

      recall()
      if (mayStore()) adopt()
    }

    // ---- views

    let view, url, from, path, reached, seen = false
    const place = () => loc.pathname + (hashRoutes ? loc.hash : '')
    const CLICK_IDS = 'gclid gbraid wbraid dclid gad_source msclkid fbclid igshid igsh ttclid twclid li_fat_id rdt_cid epik sccid ScCid qclid yclid irclickid irclid mc_cid mc_eid _kx'.split(' ')

    // Only what says where a view came from. The id of an ad click is not sent, only that there was one.
    const campaign = () => {
      const out = new URLSearchParams()
      new URLSearchParams(loc.search).forEach((value, name) => {
        if (/^(utm_(source|medium|campaign|term|content)|ref|source)$/.test(name)) out.append(name, value)
        if (CLICK_IDS.includes(name)) out.append(name, 1)
      })
      const text = String(out)
      return text && '?' + text
    }

    // Begins a view. One reached inside the site, by reloading or by going back did not come from the
    // source again.
    const open = inside => {
      leave()
      const nav = performance.getEntriesByType('navigation')[0]
      if (nav && /reload|back/.test(nav.type)) inside = true
      view = uuid()
      reached = {}
      path = place()
      url = loc.origin + loc.pathname + (inside ? '' : campaign()) + (hashRoutes ? loc.hash : '')
      from = inside ? loc.origin : (/^[\w-]+:\/\/[^/?#]*/.exec(doc.referrer) || [''])[0]
    }
    const show = () => {
      seen = true
      put('$pageview', {}, true)
    }
    const turn = () => {
      open(seen)
      show()
    }
    const moved = safe(() => { if (place() !== path) turn() })

    // ---- engaged time: the page is visible and somebody touched it in the last minute

    let active = 0, mark = 0, touched = 0, visible = false, spot
    const tick = () => {
      const now = performance.now()
      if (visible) active += Math.max(0, Math.min(now, touched + 60000) - mark)
      mark = now
      visible = doc.visibilityState === 'visible'
    }
    // A browser also says `pointermove` when the page moves under a mouse that rests, so the place counts.
    const touch = e => {
      const at = e.type === 'pointermove' && e.screenX * 100000 + e.screenY
      if (at !== false && at === spot) return
      if (at !== false) spot = at
      if (performance.now() - touched < 1000) return
      tick()
      touched = mark
    }
    // Tells the time since the last call, so the reports of one view add up.
    const leave = () => {
      tick()
      const ms = Math.round(active)
      if (!timed || !view || ms < 100) return
      active = 0
      put('$pageleave', { engaged_ms: ms }, true)
    }
    const hide = () => {
      leave()
      while (queue.length) send()
      if (!VIEWS) save()
    }

    // ---- links and marked elements

    // Host and path. A scheme that is not the web's, such as steam://, is part of it.
    const target = u => (/^http/.test(u.protocol) ? u.host.replace(/^www\./, '') : u.protocol + u.host) + u.pathname.replace(/\/+$/, '')
    const goals = []
    settings.g.forEach(safe(text => {
      const u = new URL(/^\/|^[\w+.-]+:\/\//.test(text) ? text : 'https://' + text, loc.href)
      goals.push({ text, hash: u.hash, query: [...u.searchParams], place: target(u) })
    }))
    const fits = (goal, u) => {
      const here = target(u)
      return (goal.place.endsWith('*') ? here.startsWith(goal.place.slice(0, -1)) : here === goal.place) &&
        (!goal.hash || goal.hash === u.hash) && goal.query.every(([name, value]) => u.searchParams.get(name) === value)
    }
    const follow = safe(href => {
      const u = new URL(href, doc.baseURI)
      for (const goal of goals) {
        // One view goes on to a target once, however often somebody clicks. The target itself does not.
        if (reached[goal.text] || !fits(goal, u) || fits(goal, new URL(loc.href))) continue
        reached[goal.text] = true
        put(goal.text, {}, true)
      }
    })
    const nearest = (e, is) => e.composedPath().find(n => n.getAttribute && is(n))
    const marked = (e, form) => {
      const el = nearest(e, n => n.getAttribute('data-bh-event'))
      if (!el || (el.localName === 'form') !== form) return
      const props = {}
      for (const a of el.attributes) if (/^data-bh-(?!event$)/.test(a.name)) props[a.name.slice(8)] = a.value
      put(el.getAttribute('data-bh-event'), props, true)
    }

    // ---- errors

    if (!VIEWS) {
      let count = 0
      const recent = {}
      const FRAME = /^(?:\s*at (?:async )?(?:(.+?) \()?|(.*?)@)(\S+?):(\d+):(\d+)\)?$/
      const detail = (error, handled) => {
        const real = error && error.message !== undefined
        const type = String((real && error.name) || 'Error').slice(0, 200)
        const value = String(real ? error.message : error)
        const stack = String((real && error.stack) || '')
        const lines = stack.slice(0, 32768).split('\n', 80)
        const matches = lines.map(line => line.length < 2048 && FRAME.exec(line)).filter(Boolean)
        const frames = matches.slice(0, 30).map(m => ({
          platform: 'web:javascript', function: (m[1] || m[2] || '?').slice(0, 160),
          filename: /^(data|blob):/i.test(m[3]) ? ':redacted' :
            m[3].split(/[?#]/)[0].replace(/^(https?:\/\/)[^/]*@/i, '$1').replace(/^(?:file:|[a-z]:|\\\\).*[\\/]/i, 'file:///').slice(0, 384),
          lineno: +m[4], colno: +m[5], in_app: !/-extension:/.test(m[3]),
        }))
        const cut = matches.length > 30 || lines.length === 80 || stack.length > 32768 || value.length > 1000
        return { type, value: value.slice(0, 1000), truncated: cut || undefined, mechanism: { handled, synthetic: !real }, stacktrace: { type: 'raw', frames: frames.reverse() } }
      }
      const fail = (error, handled, props) => {
        if (count >= 10) return
        const list = [detail(error, handled)]
        const { type, value, stacktrace: { frames } } = list[0]
        if (/ResizeObserver loop/.test(value) || (frames.length && !frames.some(f => f.in_app))) return
        const top = frames[frames.length - 1]
        const same = type + value + (top ? top.filename + top.lineno : ''), now = Date.now()
        if (now - recent[same] < 5000) return
        recent[same] = now
        count++
        // A cycle or an unreadable cause must not lose the original exception.
        const seen = [error]
        try {
          while (error && error.cause != null) {
            error = error.cause
            if (list.length === 4 || seen.includes(error)) { list[list.length - 1].truncated = true; break }
            list.push(detail(error))
            seen.push(error)
          }
        } catch {}
        put('$exception', { ...props, $exception_list: list })
      }
      listen(win, 'error', e => {
        if (e.message) fail(e.error || { message: e.message, stack: 'at ' + e.filename + ':' + e.lineno + ':' + e.colno }, false)
      })
      listen(win, 'unhandledrejection', e => fail(e.reason, false))
      api.error = (error, props) => fail(error, true, props)
    }

    // ---- start

    touched = mark = performance.now()
    visible = doc.visibilityState === 'visible'
    open(false)

    api.capture = (name, props) => { if (name) put(String(name), props) }
    api.page = turn
    api.push = ([method, ...args]) => api[method](...args)
    for (const name in api) api[name] = safe(api[name])
    win.bloodhog = api

    const start = () => {
      if (!manual) show()
      if (Array.isArray(early)) early.forEach(api.push)
      send()
    }
    if (doc.prerendering) doc.addEventListener('prerenderingchange', safe(start), { once: true })
    else start()

    if (!manual) {
      for (const name of ['pushState', 'replaceState']) {
        const real = history[name]
        history[name] = function () {
          const out = real.apply(history, arguments)
          moved()
          return out
        }
      }
      listen(win, 'popstate hashchange', moved)
    }
    listen(win, 'click auxclick', e => {
      // Of the other buttons only the middle one opens a link.
      if (e.type === 'auxclick' && e.button !== 1) return
      const a = nearest(e, n => /^(a|area)$/i.test(n.localName) && n.href)
      if (a) follow(a.href.baseVal || a.href)
      if (e.type === 'click') marked(e, false)
    })
    listen(win, 'submit', e => marked(e, true))
    listen(win, 'pagehide', hide)
    listen(doc, 'visibilitychange', () => {
      if (doc.visibilityState === 'hidden') return hide()
      tick()
      touched = mark
    })
    // Back from the browser's cache of whole pages: nothing ran in between, but it is seen again.
    listen(win, 'pageshow', e => {
      if (!e.persisted) return
      tick()
      touched = mark
      if (!manual) turn()
    })
    if (timed) listen(win, 'pointerdown pointermove keydown wheel touchstart', touch)
    if (VIEWS && timed) setInterval(safe(leave), 60000)
  })()
})
