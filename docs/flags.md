# Feature flags and live updates

A flag belongs to a site and an environment. Use **Flags** in the dashboard to select a site, create a switch, test a sample request and publish it. For a quick check, create a boolean flag named `ranked-matches`, leave the rollout at 100% and start a watcher. Turn the switch on and off. Connected watchers receive the current decision, then changes without a page reload or a server restart.

On a flag page, **Use this flag** and the confirmation screen show a snapshot of open connections to that site and environment. The count includes browser and server streams across all flags. One stream can cover many flags, and polling clients do not appear. You need report access to see this count. Refresh the dashboard for a new snapshot.

Choose the right environment. A browser on `localhost` or a `.local` host evaluates development flags with the usual public key. A server without a browser origin uses the environment of its key. Use the matching development key to test them together. Configure the site's allowed domains for browser calls.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/flags-dark.webp">
  <img src="images/flags-light.webp" alt="A sample staged physics rollout with two variants, exposure counts and a test context">
</picture>

## Watch in a browser

The [local demo](../README.md#try-a-rollout-and-a-crash-locally) lets you exercise both watchers, change the server decision alone and see a failed rollout in the error inbox.

Use the [full counter](install.md#any-page). Install a watcher when the game starts. The queue form also works before the script arrives.

```js
window.bloodhog = window.bloodhog || []
bloodhog.push(['watchFlag', 'ranked-matches', (value, payload) => {
  document.querySelector('#ranked').hidden = value !== true
}])
```

After the counter has loaded, call the method directly to get an unsubscribe function. A callback receives `true`, `false` or a variant name, plus the parsed payload or `null`. It runs initially and when either changes. A removed key or a failed check falls back to `false, null`. Keep a safe default while the first check is pending.

```js
const stop = bloodhog.watchFlag('physics', (value, payload) => {
  game.setPhysics(value === 'fast' ? 'fast' : 'classic', payload)
}, { plan: 'pro', release: '1.4.0' })

// When leaving this game
stop()
```

For a one-time check, use `await bloodhog.flag('physics', { plan: 'pro' })` or `await bloodhog.flagPayload('physics', { plan: 'pro' })`. A one-time result is a snapshot. A watcher is what updates a running client. Calls in the same turn with the same context share a request. Unsubscribing the last watcher closes the stream. Hidden tabs pause their stream and refresh when visible.

`identify`, `group`, `consent` and `reset` refresh the watchers. For a group, call `bloodhog.group('team', 'team-27')`, then pass group facts as the fourth argument to `watchFlag`, for example `{ team: { size: 8 } }`. Use `bloodhog.refreshFlags()` after changing a supplied property object. After a team change, properties supplied for the previous team no longer apply. Subscribe with the new team's properties.

On logout, an account switch or consent withdrawal, the counter clears the last player's decisions before requesting replacements. It drops earlier targeting facts, group memberships and replay actions. Subscribe again with the next player's facts. Call `bloodhog.reset()` at logout, even if you also call `identify` at login.

**Privacy.** Before consent in `consent` mode, after withdrawal, in `cookieless` mode or with a privacy signal, the counter sends no identity, group or targeting properties and reports no exposure. It can still check unconditional 100% boolean switches. The `views` counter has no flag methods and loads no flag code. External SDKs manage their own consent. Use `consent: false` to suppress targeting when calling the public API directly.

## Watch on a server

Use the [standalone Blood client](flag-client.md) in a Blood 0.0.28 service. It has single and batch readers, cancellable watchers, typed outcomes and reconnect handling. For a stable server context, [serve local decisions with `client.with_live`](flag-client.md#serve-local-decisions-to-requests). One background watcher refreshes the batch. Request handlers can call `flags.enabled(key)` or `flags.get(key)` without contacting Bloodhog. Evaluate per-player rules with each player's own context. Never cache one player's answer globally.

For a server in another language you can run the Blood CLI as a long-lived child and parse its stdout as JSON lines. It uses the public `bhp_` key for the intended environment, independent of any management token. Pass sensitive context on stdin. Replace the example address and key with your values.

```sh
export BLOODHOG_URL=http://127.0.0.1:8080
export BLOODHOG_KEY=YOUR_PUBLIC_KEY
printf '%s\n' '{"distinct_id":"eu-01","person_properties":{"plan":"pro"}}' |
  bloodhog --json flags-watch ranked-matches,physics --context -
```

Each line replaces the entire snapshot. The states are `on`, `off`, `variant`, `missing` and `unavailable`. Add `--once` to query once and exit. Handle process exit or access denial by returning to your application's safe default. See the [Blood client notes](flag-client.md#running-alongside-request-handlers) for the native TLS limitation and loopback proxy setup.

A JavaScript server with built-in `fetch` can copy [js/flags.mjs](../js/flags.mjs) into its own project. It has no third-party dependencies. One client can multiplex subscriptions for different players without combining their targeting contexts.

```js
import { createFlagClient } from './flags.mjs'

const client = createFlagClient(process.env.BLOODHOG_URL, process.env.BLOODHOG_KEY)
let ranked = false
const stop = client.watch('ranked-matches', { distinct_id: 'eu-01' }, value => {
  ranked = value === true
})

// Call from the request handler
export function rankedEnabled() { return ranked }

// Call during shutdown
export function shutdown() { stop(); client.close() }
```

`await client.get(key, context)` returns `{ value, payload, available, ... }`. The JavaScript client also provides `refresh()`, `pause()` and `resume()`. It sends no exposure events on its own.

## Use an existing posthog-js integration

After initializing posthog-js with your Bloodhog host and public environment key, open a flag and expand **Use this flag → With posthog-js**. The **Live PostHog updates** snippet is ready to paste into a browser module. It updates a matching element, handles loss of access and provides `stop()` for cleanup. The SDK remains responsible for player identification, consent, targeting properties and exposure reporting.

Use one subscription for the app. The example below shows how to supply a custom `render(value, payload)` function. Keep the initial state off. If your bundler disallows remote module imports, copy [flags.mjs](../js/flags.mjs) into the project and import it locally.

```js
const host = 'https://stats.example.com'
const { createFlagClient } = await import(host + '/flags.js')
const live = createFlagClient(host, 'YOUR_PUBLIC_KEY')
let online = false
const unsubscribe = posthog.onFeatureFlags((_keys, _values, status) => {
  if (!online || status?.errorsLoading) return render(false, null)
  const value = posthog.getFeatureFlag('ranked-matches') ?? false
  render(value, value === false ? null : posthog.getFeatureFlagPayload('ranked-matches'))
})
live.onRevision(revision => {
  online = !!revision
  if (online) posthog.reloadFeatureFlags()
  else render(false, null)
})

function stop() {
  unsubscribe()
  live.close()
}
```

Register multiple flag reads inside the same `onFeatureFlags` callback if needed. Only the revision callback requests a refresh. Calling `reloadFeatureFlags()` inside `onFeatureFlags` would cause repeated reloads. An unmodified SDK follows its own refresh schedule.

## Target players and control rollouts

Open a flag's test panel or use the CLI. Try an off flag as if it were enabled before exposing it to any players.

```sh
bloodhog flags-write set physics --sites rally --version 0 \
  --rollout 100 --where 'person.plan=pro' --variants 'classic=50,fast=50' \
  --payload '{"maxSteps":4}'
bloodhog flags physics --sites rally --test-enabled \
  --test '{"distinct_id":"player-42","person_properties":{"plan":"pro"}}'
bloodhog flags-write set physics --sites rally --enabled --rollout 10 --version 1
bloodhog flags physics --sites rally
```

- A new flag starts off even at 100% rollout. Pass `--enabled` in the CLI or `"enabled": true` in REST or MCP to turn it on. Changing the rollout alone preserves each flag’s on or off state. Use `--version 0` to require creation or the current version to prevent overwriting a concurrent change. Read the latest version after each edit. Omitted settings carry forward. Use `--clear where`, `--clear variants` or `--clear payload` to empty one.
- All rules must match. Repeat `--where` for another rule. Examples include `person.plan=pro|studio`, `props.level>=7`, `group.team=team-27`, `group.team.size>=5`, `country=US|CA` and `release=1.4.0`. Supply person and group properties in the request. The evaluator never looks up stored profiles by a public identifier. Browser hints may supply browser, OS, device type, host or country. A server should supply the facts it intends to test.
- Rollout is an integer percentage of eligible actors. Use `--actor person`, `--actor device` or `--actor group:team`. The same actor ID and flag key get a stable bucket. Increasing rollout keeps earlier participants eligible. Variants use a separate deterministic assignment and integer shares totaling 100. A missing required ID gives an off decision.
- Flag and variant names use letters, digits, dots, underscores and hyphens, up to 100 bytes. A site environment can hold 250 flags. A payload is public JSON of at most 4 KiB, served on enabled outcomes. Never put secrets in a flag. Enforce authorization on the server independently of any flag evaluation.

## Review and undo

Use `--review` for a preview of a single change. Changes across sites, restoration and deletion always need confirmation. Read the proposed settings and repeat the same command with the returned `--confirm TOKEN`. A concurrent edit invalidates the confirmation.

```sh
bloodhog flags physics --sites rally --history
bloodhog flags-write restore physics --sites rally --from-version 1
bloodhog flags-write restore physics --sites rally --from-version 1 --confirm TOKEN
```

The history holds the current configuration and up to 20 earlier versions, beginning with the first edit after upgrade. Use `--history --test '{"distinct_id":"player-42","person_properties":{"plan":"pro"}}'` to compare one simulated request across saved versions. A restore publishes the selected settings as a fresh version and updates watchers. It preserves the intervening versions within that limit. Deletion removes the flag and its history. Use **Turn off** if you may want the settings again. Historical exposure events remain in analytics.

## Exposure reports and errors

A flag's detail page shows reported evaluations and their outcomes over the last seven days. The full counter reports `$feature_flag_called` for known results, including false, and deduplicates repeated reads of the same version and result within a page. Evaluation by itself, previews and server watches do not increment this report. For a custom client send `$feature_flag_called` with `$feature_flag` and `$feature_flag_response` when the application uses the result, subject to consent. This is an event count. A user can receive several decisions.

Select **See related errors** to inspect [errors with this flag](errors.md#investigate-a-rollout). An error can carry recent outcomes even if the flag has since changed.

## HTTP, PostHog and MCP

The public SDK routes take an environment key. A live stream carries only an opaque revision. Requests to evaluate flags carry the context, with a 64 KiB limit. Keep tokens used for managing the server out of SDK code.

```sh
curl -fsS "$BLOODHOG_URL/flags/?v=2" -H 'Content-Type: application/json' \
  -d "{\"token\":\"$BLOODHOG_KEY\",\"distinct_id\":\"eu-01\",\"flag_keys\":[\"ranked-matches\"]}"
curl -N "$BLOODHOG_URL/flags/live/?token=$BLOODHOG_KEY"
curl -fsS "$BLOODHOG_URL/flags/revision/?token=$BLOODHOG_KEY"
```

- `POST /flags/` and `/decide/` support PostHog-style decisions. Read `featureFlags` and parse the matching JSON string in `featureFlagPayloads`. The current revision is `bloodhogRevision`.
- `GET /flags/live/` is a server-sent event stream. A first `data: {"revision":"..."}` frame identifies the current revision. On a different revision, fetch the decisions your client needs again. An empty revision means clear old decisions. Reconnect after a disconnect and refresh on the opening revision. The stream coalesces rapid edits, so use it to converge to current settings.
- `GET /flags/revision/` offers the same revision for polling or a [proxy without streaming](self-hosting.md#live-flag-updates). The official watchers fall back to this endpoint while retrying the stream. After a throttled check the counter waits for `Retry-After` with jitter, then reads the latest decision. A numeric retry delay is capped at 60 seconds.
- For immediate updates with posthog-js, use the [live refresh example](#use-an-existing-posthog-js-integration). In your own integration clear stale state on access loss. Dispose the subscription when the client closes.

Management uses bearer-authenticated `POST /api/v1/flags` and `POST /api/v1/flags_write` or the MCP tools of the same names. Definitions need `config:read` and exposure reports need `query:read`. Editing requires `flags:write`. Keep the read scope for review and restore. Use `GET /api/v1/ops` for the available schemas. Tool calls use snake_case, for example `{"action":"set","sites":["rally"],"flag":"ranked-matches","enabled":true,"version":0}`.
