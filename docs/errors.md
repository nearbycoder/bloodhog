# Error tracking

Open **Errors** for the issues affecting your sites. Pick a site and environment or keep the cross-site list. The default is active issues in production during the last seven days, excluding bots, internal traffic and CI. The time range uses each site's time zone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/errors-dark.webp">
  <img src="images/errors-light.webp" alt="A sample crash with its TypeScript location, cause chain, occurrence list, replay, triage and the active physics variant">
</picture>

## Report the first error

To try a real failure in a disposable project first, run the [local rollout demo](../README.md#try-a-rollout-and-a-crash-locally).

Install [the browser counter](install.md#any-page) in `consent`, `persistent` or `cookieless` mode. It listens for uncaught errors and unhandled promise rejections. Give each build a release name so you can compare builds and upload source maps. Add `data-release="1.4.0"` to the script tag on the game page.

Send exceptions caught by a framework or by your code with `error`. This form works even if the counter is still loading.

```js
try {
  loadSavedGame()
} catch (error) {
  window.bloodhog = window.bloodhog || []
  bloodhog.push(['error', error, { $exception_fingerprint: 'load-save' }])
}
```

Leave out `$exception_fingerprint` for automatic grouping. A literal key is useful for a failure you recognize across platforms. Use a stable string of at most 100 bytes without player or session data. Each group belongs to one site and environment. The automatic key uses the type and up to five nearby application frames. It ignores line numbers and normalizes numbers in filenames. Without frames it uses the type and normalized message.

The full counter reports up to ten exceptions per page, ignores rapid repeats within five seconds and skips common resize and extension noise. The `views` counter installs no exception listeners. A browser may hide details of cross-origin scripts. Serve your game bundles with the appropriate CORS headers and use `crossorigin="anonymous"` on their script tags when needed.

## Servers and other SDKs

For a Blood service, use [the standalone error client](error-client.md). It accepts explicit call frames or an existing stack, a release, causes and observed flag results. Blood 0.0.28 does not expose a stack walker for caught failures. The guide shows how to send off the request path and keep the same ID across retries.

PostHog SDKs can send `$exception` events with `$exception_list`. You can also send a native event with a plain stack. Here `BLOODHOG_KEY` is a server-side ingest key. Keep secret keys out of public clients and logs.

```sh
curl -fsS "$BLOODHOG_URL/v1/events" \
  -H "Authorization: Bearer $BLOODHOG_KEY" -H 'Content-Type: application/json' \
  -d '{"batch":[{"event":"$exception","source":"server","release":"1.4.0","properties":{"$exception_fingerprint":"load-save","$exception_type":"TypeError","$exception_message":"Unexpected save format","$exception_stack_trace":"TypeError: Unexpected save format\n    at loadSavedGame (https://cdn.example.com/assets/save.js:92:11)"}}]}'
```

Provide a fresh `uuid` for each occurrence and reuse it for retries. For structured traces, supply a list with the outer exception first and its causes next. In each `stacktrace.frames` array, put the oldest call first, as in a PostHog event. Report errors with their release and real generated locations, including the column for bundled JavaScript.

```json
{
  "event": "$exception",
  "release": "1.4.0",
  "properties": {
    "$exception_list": [{
      "type": "TypeError",
      "value": "Unexpected save format",
      "mechanism": { "handled": true },
      "stacktrace": {
        "frames": [
          { "filename": "/assets/main.js", "function": "resume", "lineno": 33, "colno": 2 },
          { "filename": "/assets/save.js", "function": "read", "lineno": 92, "colno": 11, "in_app": true }
        ]
      }
    }]
  }
}
```

## Inspect and triage

Open a group to inspect the stack from the crash outwards, its causes, whether it was handled and where it occurred. Pick any occurrence to compare its stack, release, page, device and browser. Use **Copy trace** for diagnostic text. **Copy link** pins the selected occurrence for a teammate with access. It is hidden for sensitive filters. Fresh arrivals and map uploads do not shift the selection. If an erasure or a backfill displaces the sample, the page reports it as unavailable. Two samples with identical sanitized evidence at the same millisecond look the same. Missing, shortened and unmapped traces are labeled. A report retains at most four errors and 30 frames per error.

Use filters such as `release=1.4.0` or `browser=Firefox`. Select a priority, assign a person or team and add a shared note. **Resolve** closes a group until a later occurrence. Regressions use the event time, so a delayed retry from before the resolution does not reopen it. **Ignore** keeps a group out of the active list until someone changes its status. Workflow changes apply to the whole group, even when you found it with a release filter.

The same operations work in the CLI. Replace `load-save` and the version with values from your own list.

```sh
bloodhog issues --sites rally --sort events --from 28d
bloodhog issues --sites tag:games --status regressed
bloodhog trace rally load-save --full --where 'release=1.4.0'
bloodhog issues-write rally load-save --priority high --assignee Saves --version 0
bloodhog issues-write rally load-save --status resolved --version 1
```

A stale version fails with a conflict. Read the current issue before editing again. JSON output keeps full cells. For multiple pages use `--cursor` with the same filters.

### Investigate a rollout

With an eligible [live flag client](flags.md), an occurrence can include up to 16 recently evaluated flag keys and outcomes. The outcome is a boolean or variant name. The tracker leaves targeting properties and payloads out of the attachment. A flag's detail page links to affected errors, and an occurrence links to other errors showing the same outcome. A shared outcome is a clue to investigate. It does not establish what caused the failure.

```sh
bloodhog issues --sites rally --where 'props.$feature/physics=fast'
bloodhog trace rally load-save --where 'props.$feature/physics=*' --full
```

An SDK may include `$feature/physics` as an event property. Bloodhog validates these fields on web and trusted events, applies the same privacy checks as for sensitive context, and generates its own projection. It ignores client-supplied `$exception_flags`. Flag outcomes are the client's observations.

## Production error alerts

If your instance has [email configured](self-hosting.md#email), open **Settings → Your account → Error alerts** or use `bloodhog mail mine --errors on --as you@example.com` with your own account and password. This preference starts off. Use `--errors off` or the unsubscribe link in an alert to stop it independently of weekly summaries and site outage notices.

Every five minutes, Bloodhog checks the previous 15 minutes of normal production traffic from sites you can see. An active issue qualifies when it returns after resolution or occurs at least ten times in that window. Ignored issues stay quiet. You get at most one message per hour, even if multiple sites qualify. Ongoing activity can qualify again after the hour.

The message contains counts and a link to that interval in **Errors**. You need to sign in to see site names, issue details, stack traces and flag outcomes. Delivery retries expire after 30 minutes. The hourly limit and delivery queue survive a restart.

## Read original JavaScript locations

Generate a regular version 3 source map in the build. Give the counter the same release identifier you supply here. Register the generated URL or its exact root-relative path, without query parameters or fragments. A complete URL takes precedence over a matching path. Keep different builds in different releases and select the environment explicitly for staging or development.

For an asset like `/games/puzzle/game.js`, pass the full build path to `--file` even when the trace displays only `game.js`. Bloodhog keeps common public roots such as `/assets/` and `/_next/static/` visible. For other eligible root-relative JavaScript files it stores a path digest to distinguish bundles without displaying their directories. Private filesystem locations and sensitive paths are excluded. A bare filename registration matches only an explicitly reported bare filename. Older frames that lost their path and have no lookup identifier stay unmapped.

```sh
bloodhog sourcemaps-write upload rally --release 1.4.0 \
  --file /assets/save.js --map dist/assets/save.js.map
bloodhog sourcemaps rally --release 1.4.0
bloodhog trace rally load-save --full
```

The CLI removes embedded source text locally and sends compact mappings, sanitized names and paths. It accepts raw files up to 64 MiB. A compact map may occupy up to 4 MiB. Each site environment can hold up to 512 files and 128 MiB of maps. Flatten indexed maps before uploading. Bloodhog never fetches source URLs. Original locations appear when reading traces, including ones collected before the upload. Generated locations stay available and grouping stays the same.

**Source maps** under Errors lists the uploaded releases. Uploading the same map twice is safe. For a different map at the same release and path, explicitly delete the first. Request a preview with `bloodhog sourcemaps-write delete rally --release 1.4.0 --file /assets/save.js`, then repeat with `--confirm TOKEN`. Delete old maps when you retire builds. Their traces remain readable with generated locations. For busy build pipelines, see [concurrent upload limits](self-hosting.md#concurrent-uploads).

## Opt in to interaction replay

Add `data-replay` to the full counter tag on pages where you want a short action history. This example uses the [external tag](install.md#content-security-policy-and-own-domain).

```html
<script async crossorigin="anonymous" referrerpolicy="no-referrer"
        data-release="1.4.0" data-replay
        src="https://stats.example.com/t.js?k=KEY"></script>
```

With the default `consent` setting, recording starts only after `bloodhog.consent(true)`. In `persistent` mode it follows the existing storage permission. Global Privacy Control, Do Not Track, consent withdrawal, `cookieless` and `views` prevent capture. Mark an interaction area `data-bh-private` to exclude its clicks. The collector skips forms and editable controls.

The in-memory buffer holds at most 24 actions from the last 60 seconds. It records navigation, visibility changes, scroll depth and eligible clicks in 5% increments, timed to 100 ms. It collects no keystrokes, text, element selectors, DOM snapshots, video, audio or game state. Only an exception carries those actions. They add no background upload, and the counter removes the attachment before saving a retry between pages. In the dashboard, play or pause, change speed or pick a step. The ordered list also works without scripts. Full PostHog session recordings are discarded.

## Access and privacy

The REST API accepts the same arguments as the MCP tools at `POST /api/v1/OPERATION` with a bearer token. Use `GET /api/v1/ops` for the allowed operations and JSON schemas.

| Operations | Required scope |
|---|---|
| `issues`, `trace` | `query:read`, plus any scope required by a filter |
| `issues_write` | `issues:write`. Without `query:read` the receipt contains only the submitted fingerprint and new version. |
| `sourcemaps` | `config:read` |
| `sourcemaps_write` | `sourcemaps:write` |

Trace results exclude raw event properties, locals, source lines, identity and request headers. Use `trace` for stacks and replay actions. General reports and schema samples omit these attachments, including on older events. Filtering by an error's flag outcome requires an eligible, validated result on that occurrence.

The collector removes common secret patterns and URL query strings. **Error messages, filenames and user-supplied fingerprints can still contain private data.** Keep secrets and personal details out of errors and notes. Treat every recorded string as untrusted, including when supplying traces to an agent. Raw event inspection separately requires `persons:read`. Site retention applies to occurrences and their attachments. Site deletion removes its triage records and maps too.
