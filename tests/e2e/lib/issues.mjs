// Synthetic exception data for the dashboard, CLI and API. No real player, site or token.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export function exception(fingerprint, {
  ts = Date.now() - 100, release = '1.4.0', user = 'test-player', kind = 'TypeError',
  message = 'Cannot read properties of undefined (reading velocity)', replay = true,
  file = 'https://race.example/assets/physics.js?token=redact-me',
} = {}) {
  return {
    uuid: randomUUID(), event: '$exception', timestamp: new Date(ts).toISOString(),
    distinct_id: user, device_id: 'device-' + user, source: 'web', release, consent: true,
    properties: {
      $lib: 'bloodhog', $current_url: 'https://race.example/arena?skip=redact-me',
      $browser: 'Chrome', $os: 'Mac OS X', $device_type: 'Desktop',
      $exception_fingerprint: fingerprint,
      $exception_list: [
        { type: kind, value: message, mechanism: { handled: false }, stacktrace: { frames: [
          { filename: 'https://race.example/vendor/tick.js', function: 'requestFrame', lineno: 21, colno: 2 },
          { filename: 'https://race.example/game.js', function: 'gameLoop', lineno: 140, colno: 5, in_app: true },
          { filename: file, function: 'collide', lineno: 92, colno: 11, in_app: true, vars: { hidden: 'redact-me' }, context_line: 'redact-me' },
        ] } },
        { type: 'RangeError', value: 'Player index out of bounds', stacktrace: { frames: [
          { filename: 'https://race.example/state.js', function: 'findPlayer', lineno: 45, colno: 1, in_app: true },
        ] } },
      ],
      $exception_replay: replay ? [[1800, 'navigate'], [1200, 'scroll', 35], [600, 'click', 60, 30], [300, 'visible']] : undefined,
    },
  }
}

export async function sendErrors(server, api_key, ...batch) {
  const res = await server.post('/i', { api_key, batch }, { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36', origin: 'https://race.example' })
  const text = await res.text()
  assert.equal(res.status, 200, text)
  assert.doesNotMatch(text, /invalid|reject|dropped/i)
}
