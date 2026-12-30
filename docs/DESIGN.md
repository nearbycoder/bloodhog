# bloodhog design

Self-hosted product analytics for any web app or application, written in Blood. One container, one data volume, many sites, one place to ask questions. Humans use the web UI; agents use the API, CLI or MCP. All four run the same operations.

This document is binding. If code needs to differ, change this file in the same commit and say why.

## Principles

1. **One operation layer.** Every read and write is one typed argument struct and one handler in `pkg/ops`. REST, CLI, MCP and UI are thin adapters over it. No adapter has logic of its own.
2. **An accepted event is a stored event.** Ingest answers 200 only after a group commit with `synchronous=FULL`.
3. **No app type in the core.** Meaning comes from goals (`@signup`, `@activate`, `@purchase`) that each site maps to its own events. SaaS, content, commerce, game, mobile, backend and CLI are presets: data, not code paths.
4. **Honest numbers.** Never add up uniques. Mark incomplete periods. Say what was excluded, capped or sampled. An unreadable segment is an error, never a smaller number.
5. **Private by default.** No raw IP or full user agent on disk. Query strings are stripped except for allow-listed keys. People are never joined across sites unless the operator puts those sites in a link group.
6. **Small answers.** Default output for agents is a one-line summary, notes, and a compact table with a cursor.
7. **Untrusted text is data.** Event names, URLs, titles and error messages come from the public. Escape them in HTML, never place them in tool descriptions, and mark them as data in agent output.

## Layout

| Path | Namespace | Caps | Holds |
|---|---|---|---|
| `pkg/core` | `core` | none | ids, event row, `Query` and result types, time zones and day boundaries, errors, scopes, compact table and columnar JSON output |
| `pkg/wire` | `wire` | none | decode PostHog v0/v1 and native bodies, normalise, clean URLs, user agent and bot marks, channel rules, money |
| `pkg/engine` | `engine` | none | segment codec, MemTable, kernels: trend, breakdown, funnel, retention, sessions, overlap, lifecycle |
| `pkg/store` | `store` | Clock, Fs, Stdio, Random | the one SQLite file: hot log, segments, dictionaries, dedupe, identity, metadata, auth, audit, migrations |
| `pkg/ops` | `ops` | from store | operation structs and handlers, permission checks, query admission |
| `pkg/charts` | `charts` | none | SVG/HTML string charts used by UI and exports |
| `app/server` | `server` | host | HTTP, the two worker pools, jobs, signing in, MCP over HTTP, static assets, UI pages |
| `app/ui`, `app/wasm` | `ui`, `island` | none | pages, and the one WASM module with their four live parts, on blood-web |
| `app/assets` | `assets` | none | style sheet, icon, blood-web's three small scripts, and `files.blood`, which holds all of them and the module, packed |
| `app/cli` | `cli_app` | host | the `bloodhog` binary: `serve`, all operations, `mcp` stdio bridge, `capture`, `backup`, `healthcheck` |
| `js/` | | | the browser tracker, the only JavaScript written for this project that a browser runs |
| `deploy/` | | | Dockerfile, compose files, smoke test |
| `tests/e2e/` | | | the built program driven from outside by posthog-node, recorded posthog-js bodies, the MCP SDKs, REST and the CLI, checked against a count made in the test |
| `tests/ui/` | | | the pages in a real headless Chrome with made-up traffic, and `shots.mjs`, which takes pictures of all of them |
| `bench/` | | host | speed measurements on made-up events and the crash test's feeder, not part of the product |

Time zones: `pkg/core` embeds the IANA database (`scripts/gen-tz.mjs` writes `tzdata.blood`, 1970 to 2100) and does not use Blood's `pkg/time`. That package needs the Fs capability, which would pass to every package that knows a day boundary, and it reads files a browser island does not have. The price: new zone rules need a new release.

`scripts/check.sh` runs check, lint and tests, and must pass before a commit. `scripts/e2e.sh` builds the program and runs `tests/e2e`; it needs Node and, the first time, npm. `scripts/ui.sh` does the same with `tests/ui`; it needs Node and a Chrome.

`node scripts/build-ui.mjs` writes `app/assets/files.blood` and must run after a change to the style sheet, the live parts, `pkg/charts` or `app/wasm`; it needs `wasm-ld` from LLVM. The result is committed, so building the server needs no second target, and `scripts/check.sh` fails when it is older than its sources.

Files stay under 800 lines. Packages without caps stay pure so they test fast and can compile to WASM.

## Data model

- **site**: slug, name, tags, domains with optional path prefix, time zone, currency, week start, controller, preset.
- **dataset** = site + environment (`prod`, `staging`, `dev`), a dense u32. Everything is keyed by dataset. `localhost` and `*.local` traffic goes to `dev` even with the prod key. `dev` never appears in cross-site answers.
- **key**: public (write only, in clients) or secret (trusted ingest), bound to a dataset. States: active, retired (accepted with a warning), blocked.
- **event**: `ts` (corrected), `client_ts`, `received_at`, `uuid`, `name`, `aid`, `id_kind` (none, device, user, cookieless), `device`, `session`, `window`, `view`, `g0..g4`, `source`, `trusted`, `traffic` (normal, internal, bot, ci), `privacy` bits, host, path, screen, country, region, browser, os, device type, release, `amount` (i64 minor units, may be negative), `currency`, `txn`, and the cleaned remaining properties.
- A person is the ids known to belong together. An anonymous id joins a known user; two known users are joined only when a secret key insists, so a shared browser does not melt people together. A merge that somebody undid is never repeated by later events.
- **aid** is the dense per-dataset id of the raw `distinct_id`. A person id is never written on an event; `aid -> person` is applied at query time, so a merge or its undo is one map change.
- **session** rows hold entry facts (referrer domain, UTM, click id kind, landing path, channel), start, end, views, events, actions (events that are neither a view nor passive), engaged time. A session bounced when it has one view, no action and is shorter than 10 seconds. 30 minutes idle, 24 hours at most. Server, CLI and import events never open a session.
- **money**: one count per `(dataset, event name, txn)`; a trusted event beats an untrusted one. Currencies are never added together.
- **groups**: up to 5 types per site; a slot is never reused.
- **link group**: sites whose people may be counted as one. They need one controller, and people are joined by the person property `link_id`, never by an address or a device. `sites_write` with `link` and `unlink` makes and ends one; it needs the scope `links:write`, which only owners have, and sight of every site in the group.

## Storage

One SQLite file at `/data/bloodhog.db`, WAL, `synchronous=FULL`, opened trusted, guarded by an exclusive lock on `/data/bloodhog.lock`. One writer task.

- Requests that wait for the disk share the next commit. One of them leads, and the lead goes to the oldest one waiting, so nobody starves.
- `hot` is the durable append-only log of events not yet in a segment. One row holds the events of one dataset in one commit.
- `segment` + `seg_col` hold columnar zstd blobs. A segment covers one dataset and one UTC month, sorted by `ts`, at most 65,536 rows and 32 MiB of raw input. Every blob starts with a format version byte. Integer columns support negatives and the full 64-bit range.
- The header of a blob also holds its column, its number of rows and a checksum, so a damaged or misplaced blob is an error.
- `engine` asks for blobs through its service `Shelf`, which `store` provides. The engine never touches SQLite or a file.
- Dictionaries (event names, property keys, values where needed, distinct ids) are per dataset. Property keys are capped at 1,000 per dataset; the rest go to one overflow column and raise a warning. Event names are capped at 5,000; the rest are stored as `(other)`.
- `dedupe` is keyed by `(dataset, uuid)`, partitioned by receive day, kept 30 days. Check and insert happen in the event's own transaction.
- An old segment is deleted only when no running query holds a directory version that lists it.
- No read transaction spans a query. Checkpoint (`TRUNCATE`) at start and after each flush, and on `ResourceLimit` checkpoint and retry.
- Limits are in bytes as well as rows for the queue, group commit, MemTable, flush and merge.
- A batch that cannot be stored is split until the bad event is isolated, dropped and counted; it never blocks others.
- Disk nearly full: refuse ingest with 503 while deletes and reads still work. A reserve file is released to make room, and made again before ingest goes on.
- Deleting a person rewrites the segments holding them, removes their id strings, and records a tombstone that is replayed after a restore. Tombstones are keyed hashes in `bloodhog.db.erased`, outside the database, because a restored database is older than the deletion. Keep that file when restoring. A database up to 512 MiB is rewritten afterwards so that no freed page holds old text.
- Backups: a checkpoint, then a copy of the database file while further checkpoints are held back, so ingest goes on and the copy is one moment. The copy gets its name only after `integrity_check` and after every segment and hot row in it was decoded. This replaces `VACUUM INTO` by a bundled `sqlite3`: a second program is not needed, and `integrity_check` alone does not see a damaged blob.
- The server makes a copy once a day in `data/backups` and keeps the newest two (`BLOODHOG_BACKUP_KEEP`); `bloodhog backup` makes one now. They are on the same disk, so they help against mistakes, not against losing the disk.
- A data folder that the server creates is readable only by its user, and so is the file of salts.
- The salts of cookieless ids live in `bloodhog.db.salts`, are deleted with their day, and are never part of a backup. A backup would otherwise make old days linkable for good.
- `dev` keeps 30 days unless told otherwise. Retention removes whole months, with their visits and the people nobody saw since.
- Deleting a site removes its events, people and settings. The id of a dataset is never given out again.
- Schema migrations are numbered, run at start in a transaction, and refuse a database newer than the binary.

## Ingest

Paths: `/i` (neutral name for our own clients), `/i/v1/analytics/events` and `/i/v1/ai/events` (PostHog v1); `/batch/`, `/e/`, `/i/v0/e/`, `/capture/`, `/track/`, `/engage/` (v0); `/array/{key}/config` and `/config.js`; `/flags/` and `/decide/`; `/v1/events` (native, same shape as v1). Trailing slash optional.

- Success is `200 {"status":1,"results":{}}`. Overload or full disk is `503` with `Retry-After`. Unknown key is `401`. A bad event inside a good batch is dropped, counted by reason and visible in ingest health.
- Bodies are sniffed (gzip magic, JSON, base64, form), never trusted by header. At most 20 MiB compressed and 64 MiB inflated, 64 KiB per event (1 MiB for `$exception` and `$ai_*`), with a cap on bytes in flight.
- The body decides the protocol, not the path. An event is `event`, `uuid`, `distinct_id`, `timestamp`, `session_id`, `window_id`, `view_id`, `device_id`, `source`, `release`, `consent`, `groups`, `properties`, `options`, `$set`, `$set_once`, `$unset`. Only `event` and the key are required. The PostHog name of each inside `properties` means the same; the outer one wins.
- At most 1,000 events per request. A property value keeps 24 levels, 200 items per list and 8 KiB per text (whole texts for `$exception` and `$ai_*`).
- `results` names only dropped events. Reading `Request` and `Target` is all `wire` gets: the server passes time, salts and random bytes in.
- An event with no `uuid` gets one, so its retry counts twice (warning). An unreadable `uuid` becomes a hash of its text, so its retry does not.
- Ids such as `undefined`, `guest` or `0` mean no actor. A backend event with `$process_person_profile: false` has none either: posthog-node makes up an id for each.
- The cookieless id is `HMAC(salt of the event's day, dataset, address, user agent)`. The host is left out because the dataset stands for the site, and a visitor who goes from `www` to `app` is one visitor. It replaces ids the browser made up, never the id of a user the app names, unless that user said no. It is never linked to a person. Events of a day whose salt is gone have no actor.
- `Sec-GPC` or `DNT` without consent means a cookieless id, no person properties and no click id kind.
- `$merge_dangerously` needs a secret key.
- An event that can begin a visit carries `entry`. For posthog-js it comes from `$session_entry_*`, because its `utm_*` and `$referrer` repeat old values on every page. The site's own domains and common checkout and login hosts are not referrers. `?ref=` and `?source=` count as a campaign source only when they hold a known name or a domain, since sites also put invitation codes there.
- `value` with `currency`, or on `purchase` and `refund`, becomes `amount`. No currency means the site's, with a warning. An unreadable amount stays a property.
- Values under names such as `password` or `token`, and card numbers in groups, are replaced. URLs anywhere in a text lose their query. Path parts that hold an email address or a random token become `:redacted`.
- CORS is open on ingest paths only, with no credentials.
- Clock skew is corrected from the send time. Late events update their real day.
- The client address is the N-th `X-Forwarded-For` entry from the right (`BLOODHOG_PROXY_HOPS`, default 1), used for rate limits, country and bot marks, then discarded.

## Queries

One `core.Query`: `sites` (slugs, `tag:x`, or `*`), `env`, `kind` (trend, funnel, retention, sessions, web, revenue, errors, overlap, lifecycle), `events` or goals, `measure`, `actor` (person, session, device, group slot), `where`, `by`, `from`, `to`, `interval`, `tz`, `compare`, `window`, `cohort`, `periods`, `traffic`, `limit`, `cursor`. `site` is a normal breakdown column.

- `Query.check` reads every part once and returns a `Plan`; `engine` takes only a `Plan`. A combination that has no meaning is refused with the call to make instead, never ignored.
- `window` is the funnel's conversion window. `cohort` (first_ever, first, recurring) and `periods` shape retention. `traffic` (normal, all, internal, bot, ci) replaces the default exclusion. `interval` also takes `auto`, which is a total when `by` is set, and `total`.
- `7d` is today and the six days before it. A date as `to` is included.
- A cursor carries a mark of the arguments it belongs to and is refused with others. It is not a secret and grants nothing.
- Engine results are typed (`core.Report`); only `Report.answer` turns them into a table. A breakdown keeps 1,000 values and one `(other)`.
- Overlaps of fewer than 10 people show as `<10`.
- Users and sessions counted without naming an event come only from events a person caused: not passive ones, and none sent by a server. A site that has only such events gets a note.
- A payment is one `(event name, txn)` over all history, chosen before filters: the trusted one, else the earliest.
- A visit belongs to the period it began in. An event without a session, such as a payment sent by a backend, gets the source of the person's last visit up to 30 days before.
- Splitting visits by page puts a visit under every page it saw, so the rows add up to more than the total.

- Days, weeks and months use the site's time zone with explicit boundaries, so 23 and 25 hour days are right. Cross-site answers use each site's own days and say so.
- Bots and internal traffic are excluded by default and counted in a note.
- Funnels are ordered, with a conversion window. Equal timestamps go in step order; the first of two step-1 matches is kept. One event serves one step. A person who can finish only from a later step 1 counts as finished. A group is the value at step 1.
- Retention defaults to first-ever, at day 1, 7 and 30; unfinished periods are empty, not zero. `where` applies to the first event too. Retention and lifecycle leave out ids that change every day, with a note.
- `overview` counts everybody who was active, also in an app without pages or visits. `converted` is how many of them did the goal `convert`, which each site maps to its own event; presets do that.
- Admission: two queries at once, 20 seconds and 256 MiB each (`BLOODHOG_QUERIES`, `BLOODHOG_QUERY_MB`). The next ones wait up to 5 seconds and are then told to come back. Queries run in a pool separate from ingest. Cardinality is capped at top N plus `(other)`.
- No SQL over events in the first release; raw export is available instead.

## Access

- First run prints a one-time setup token (or takes `BLOODHOG_SETUP_TOKEN`). Without a user, each start prints a new one and the old one stops working. No default password.
- Passwords use argon2id. Session and API tokens are random and stored only as BLAKE3 hashes. Cookies are `__Host-`, HttpOnly, SameSite=Lax. Cookie-carrying writes need a same-origin check.
- Only a signed-in user makes, lists and revokes tokens and changes users: a token can never make another one. A token never gives more than its user has, now or later. Nobody has `persons:read` until it is granted by name, not even the first user.
- Sign-in is limited to 10 tries a minute for each address, then answers 429.
- Tokens carry scopes and a site list. Person data needs `persons:read`, separate from every role. The default agent token can read reports and add annotations only.
- Destructive operations return a preview and a confirm token first. Every write lands in the audit log with the token's name.

## Agent surface

Eight MCP tools: `overview`, `query`, `events`, `schema`, `sites`, `sites_write`, `flags`, `flags_write`. `ops.SERVED` lists those that have a handler; until the flags engine exists the last two are left out of the tool list, `/api/v1/ops` and the CLI, and `/flags/` answers like a project without flags. A caller sees only the tools its scopes allow. Same structs as `/api/v1/*` and the CLI. In `sites_write` and `flags_write` an empty list changes nothing and `clear` empties a setting by name, because a command line cannot tell an empty list from an absent one; goals are `NAME=EVENT` with optional conditions. MCP is stateless over `/mcp` (2025-06-18, 2025-11-25, 2026-07-28) with a bearer token; `bloodhog mcp` bridges stdio. Errors say what to send instead.

## Server

- One reactor thread, and two worker pools: ingest (32) and everything that reads (6), so a slow report never delays an event. A worker parses a body under a semaphore of two and then waits for the commit outside it. Each request gets its own answer from the commit that holds it.
- `/healthz` says the process answers. `/readyz` says it can store: it is 503 before the first round of upkeep and while the disk is full.
- Limits: 100 requests a second for each client address with bursts of 400, 2,000 a second for each public key with bursts of 10,000, 128 MiB of bodies in flight. Refused ones get 429 or 503 with `Retry-After`. Requests with a secret key have only the limit of bytes, because the servers of an app share one address.
- `X-Forwarded-For` is the only source of a client address. Without a proxy that sets it there is no limit by address, no country and no cookieless id, because `pkg/http` does not tell the address of a connection.
- On SIGTERM it takes no more connections, finishes open requests for up to 5 seconds, ends the pools, then the jobs, and closes the store last.
- A second server on the same data waits for the lock (`BLOODHOG_LOCK_WAIT_S`, 60) and listens only then.
- Settings come from the environment, and the options of `serve` win: `PORT` or `BLOODHOG_PORT`, `BLOODHOG_DATA`, `BLOODHOG_URL`, `BLOODHOG_SETUP_TOKEN`, `BLOODHOG_PROXY_HOPS`, `BLOODHOG_COUNTRY_HEADER`, `BLOODHOG_SECURE_COOKIES`, `BLOODHOG_LOCK_WAIT_S`, `BLOODHOG_INGEST_WORKERS`, `BLOODHOG_QUERY_WORKERS`, `BLOODHOG_QUERIES`, `BLOODHOG_QUERY_MB`, `BLOODHOG_IP_PER_SEC`, `BLOODHOG_IP_BURST`, `BLOODHOG_KEY_PER_SEC`, `BLOODHOG_KEY_BURST`, `BLOODHOG_BACKUP_KEEP`. A value that cannot be read stops the start and is named.

The CLI reads its address and token from `BLOODHOG_URL` and `BLOODHOG_TOKEN`, or from the file `login` writes with mode 0600. Secrets come from a hidden prompt or stdin, never from the command line. It exits with 0 when the server did it, 1 when the server refused, and 3 when there was no usable answer.

## Pages

- Addresses: `/` (all sites), `/sites/{site}`, `/sites/{site}/install`, `/sites/{site}/settings`, `/new`, `/reports`, `/settings` (API tokens), `/settings/people`, `/setup`, `/login`. Range, filters, environment and the chosen number are in the query string, so every view can be kept and shared. `/ui/...` answers parts of a page to its own script.
- The query pool answers them, so a page never delays an event. Pages call `pkg/ops` like an agent does, with the rights of the signed-in user. `pkg/ops/board.blood` adds what an answer in text cannot give: several reports in one slot, where a refused one costs only its own panel, and typed facts about a site.
- **Every page is complete without a script.** Links and forms do everything; each chart has its numbers as a table. The module (93 KB packed) adds four parts: values of a chart by pointer and arrow keys, the live panel, finding a site while typing, and a sign that a page is loading. Copy buttons come from blood-web.
- A form posts to its own page and is refused unless `Origin` or `Sec-Fetch-Site` says it comes from there. When it worked the reader is sent on; when not, the page returns with what was typed, except a password. Deleting a site and making a key ask once more with the confirm token of `sites_write`.
- The content policy allows only files of this server: no inline script or style, no frame, no form to elsewhere. The module needs `wasm-unsafe-eval`. So a place on a chart is an SVG attribute or a class, never a style. A page with a new secret is not compressed. Files have the hash of their content in the address and are kept for a year.
- Text from outside is escaped by blood-web, or by `charts.esc` in the markup of charts and lists. No other markup is inserted.
- A site in `views` mode says "views" everywhere, and has no visitors, visits, bounce rate, funnel or retention to click on. A site whose events have no page views, such as a backend, has no panels for sources, pages and devices. Countries appear only once one is known.
- The last point of a chart is dotted when its period is not over, and so is the last point of the period before, which ends at the same time of day. Changes have no colour, because more is not always better.

## Client side

- The tracker is hand-written JavaScript, because a WASM one measured 15 times larger. It handles SPA routes, bfcache, page leave, consent, GPC, sessions in `localStorage`, retries with stable event ids, errors, and `data-bh-event`. It uses `fetch` with `keepalive`, not `sendBeacon`. Storage names include the site key.
- `id_mode` per dataset:
  - `views`: no visitor identity of any kind. See below.
  - `cookieless`: a daily rotating id made on the server; nothing is stored in the browser.
  - `consent` (default): cookieless until the app reports consent, then persistent.
  - `persistent`: an id in `localStorage` from the first view.
- The server enforces the mode. In `views` it drops any id, session, group, person property or `$identify` a client sends, so a misconfigured or third-party client cannot identify anyone.

### Views mode

For sites that want to know where visits come from and what gets used, without following anyone. It answers three questions: which sources send views, how many go on to a target such as `/play`, and, if turned on, how long a page is used.

- Events are stored with `id_kind = none` and no `aid`, `device` or `session`. No hash of the address or browser is made, not even a daily one. The tracker writes no cookie and no storage.
- `view` is a random id held in memory for one page load. It joins a view to its own page-leave and time, and to nothing else.
- **Source**: referrer domain and UTM fields of the view itself. A view reached from the same site has no `entry`, so it never counts as direct. posthog-js reports the first page's referrer on every page, so with it only the session's entry page has a source.
- Events that only say who somebody is (`$identify`, `$set`, `$create_alias`, `$groupidentify`) are dropped with the reason `views_only`.
- **Reaching a page or an app**: a click on a link that matches a goal, same-site or outbound, sends the target with the source of the view it left. So `source -> /play` is counted on the page that holds the link, and the target needs no tag. Arrivals from elsewhere on an untagged target are not counted, and answers say so. A site can also name an event as its goal.
- **Time** is optional and off unless turned on: engaged time only (page visible, and input in the last 60 seconds), sent on hide and every 60 seconds. It needs the tag on the page being timed.
- Answers say "views", never "visitors" or "users". Queries that need an actor (uniques, retention, multi-page funnels, overlap, lifecycle, link groups) are refused for these datasets with the reason, and cross-site answers leave them out of such measures with a note.
- PostHog SDKs work by changing their host.

## Release and deploy

- Images are built, smoke-tested and published to ghcr.io by GitHub Actions. Servers only pull; they never compile.
- A push to `main` that passes every check publishes an image tagged with its commit, then moves the `production` branch to a commit whose compose file pins that image by digest. Coolify watches `production` through its signed push webhook, so a failed build never deploys and no Coolify credential is stored in GitHub.
- The old container stops before the new one starts, because there is one writer. The new one waits for the data lock. Rolling back is moving `production` to an earlier commit, unless a migration ran.

## Operating limits

Exactly one replica. `blood run bench/engine --release -- 5000000` measures the engine alone: 5 million events take 105 MiB, and a report over all 60 sites takes 37 to 153 ms on one core of an Apple M5 Max. Comfortable to about 25 million events on a small VPS; that figure is an estimate until measured there.

`blood build bench/store --release` gives a program that measures ingest through the whole store: dictionaries, dedupe, people, visits and `synchronous=FULL`. On an Apple M5 Max it stores 105,000 to 121,000 events a second in batches of 1,000, and 60,000 a second when 32 clients send one event each. macOS does not wait for the disk's own cache as Linux does, so a server will be slower for small batches. `scripts/crash-store.sh` kills it again and again and checks that every promised event is there once.

bloodhog is an independent project. It is not affiliated with or endorsed by PostHog.
