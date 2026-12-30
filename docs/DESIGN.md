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
| `pkg/letter` | `letter` | none | what each mail says, in HTML and in plain text made of the same blocks |
| `pkg/charts` | `charts` | none | SVG/HTML string charts used by UI and exports |
| `app/server` | `server` | host | HTTP, the two worker pools, jobs, signing in, the mailer, MCP over HTTP, static assets, UI pages |
| `app/ui`, `app/wasm` | `ui`, `island` | none | pages, and the one WASM module with their four live parts, on blood-web |
| `app/assets` | `assets` | none | style sheet, icon, blood-web's three small scripts, and `files.blood`, which holds all of them and the module, packed |
| `app/cli` | `cli_app` | host | the `bloodhog` binary: `serve`, all operations, `mcp` stdio bridge, `capture`, `backup`, `mail`, `healthcheck` |
| `js/` | | | the browser counter (`tracker.js`), the only hand-written JavaScript of the product, and its build, which writes `pkg/wire/tracker_js.blood` |
| `deploy/` | | | Dockerfile, compose files, smoke tests of an image and of the compose files, the release script |
| `tests/deploy/` | | | the release script against a repository on disk, and whether the files that say how bloodhog runs agree |
| `tests/e2e/` | | | the built program driven from outside by posthog-node, recorded posthog-js bodies, the counter in a real browser, the MCP SDKs, REST and the CLI, checked against a count made in the test |
| `tests/ui/` | | | the pages in a real headless Chrome with made-up traffic, and `shots.mjs`, which takes pictures of all of them |
| `bench/` | | host | speed measurements on made-up events and the crash test's feeder, not part of the product |

Time zones: `pkg/core` embeds the IANA database (`scripts/gen-tz.mjs` writes `tzdata.blood`, 1970 to 2100) and does not use Blood's `pkg/time`. That package needs the Fs capability, which would pass to every package that knows a day boundary, and it reads files a browser island does not have. The price: new zone rules need a new release.

`scripts/check.sh` runs check, lint and tests, and must pass before a commit. `scripts/e2e.sh` builds the program and runs `tests/e2e`; it needs Node, Google Chrome (or `BROWSER=webkit` and the like) and, the first time, npm. It also fails when `tracker_js.blood` is not what `tracker.js` gives or is over its size limit. `node --test tests/deploy/*.test.mjs` needs Node and git. `scripts/ui.sh` runs `tests/ui`; it needs Node and a Chrome. CI runs all of them.

`node scripts/build-ui.mjs` writes `app/assets/files.blood` and must run after a change to the style sheet, the live parts, `pkg/charts` or `app/wasm`; it needs `wasm-ld` from LLVM. The result is committed, so building the server needs no second target, and `scripts/check.sh` fails when it is older than its sources.

Files stay under 800 lines. Packages without caps stay pure so they test fast and can compile to WASM.

## Data model

- **site**: slug, name, tags, domains with optional path prefix, time zone, currency, week start, controller, preset.
- **dataset** = site + environment (`prod`, `staging`, `dev`), a dense u32. Everything is keyed by dataset. `localhost` and `*.local` traffic goes to `dev` even with the prod key. `dev` never appears in cross-site answers.
- **key**: public (write only, in clients) or secret (trusted ingest), bound to a dataset. States: active, retired (accepted with a warning), blocked.
- **event**: `ts` (corrected), `client_ts`, `received_at`, `uuid`, `name`, `aid`, `id_kind` (none, device, user, cookieless), `device`, `session`, `window`, `view`, `g0..g4`, `source`, `trusted`, `traffic` (normal, internal, bot, ci), `privacy` bits, host, path, screen, country, region, browser, os, device type, release, `amount` (i64 minor units, may be negative), `currency`, `txn`, and the cleaned remaining properties.
- A person is the ids known to belong together. An anonymous id joins a known user; two known users are joined only when a secret key insists, so a shared browser does not melt people together. A merge that somebody undid is never repeated by later events, also not through a third id.
- Which of two people keeps the number does not matter to anybody, so the one with fewer ids moves. A sign-in costs the same however many ids the other person has. What the user's side knows wins over what the visitor's side knew. The merge keeps what it replaced, so undoing it brings both back.
- **aid** is the dense per-dataset id of the raw `distinct_id`. A person id is never written on an event; `aid -> person` is applied at query time, so a merge or its undo is one map change.
- **session** rows hold entry facts (referrer domain, UTM, click id kind, landing path, channel), start, end, views, events, actions (events that are neither a view nor passive), engaged time. A session bounced when it has one view, no action and is shorter than 10 seconds. 30 minutes idle, 24 hours at most. Server, CLI and import events never open a session.
- **money**: one count per `(dataset, event name, txn)`; a trusted event beats an untrusted one. Currencies are never added together.
- **groups**: up to 5 types per site; a slot is never reused.
- **link group**: sites whose people may be counted as one. They need one controller, and people are joined by the person property `link_id`, never by an address or a device. `sites_write` with `link` and `unlink` makes and ends one; it needs the scope `links:write`, which only owners have, and sight of every site in the group.

## Storage

One SQLite file at `/data/bloodhog.db`, WAL, `synchronous=FULL`, opened trusted, guarded by an exclusive lock on `/data/bloodhog.lock`. One writer task.

- Requests that wait for the disk share the next commit. One thread makes all commits of events, and after each it lets one of the others that wait for the writer (a flush, a sign-in) go first. It has to be one thread: the allocator keeps blocks per thread, and when 32 ingest workers took turns, each kept nearly empty blocks for what the writer remembers, and memory grew for hours. In `store` without its writer task, as in tests and in the CLI, the first request that comes commits until nobody waits.
- That thread's time is shared between sites. A commit takes events of the dataset that used the least of it lately first, and ends after 100 ms even when more waits, so the next event of a small site waits for one commit whatever another site sends. A batch can be spread over several commits and is answered when all of it is decided.
- `hot` is the durable append-only log of events not yet in a segment. One row holds the events of one dataset in one commit.
- `segment` + `seg_col` hold columnar zstd blobs. A segment covers one dataset and one UTC month, sorted by `ts`, at most 65,536 rows and 32 MiB of raw input. Every blob starts with a format version byte. Integer columns support negatives and the full 64-bit range.
- The header of a blob also holds its column, its number of rows and a checksum, so a damaged or misplaced blob is an error.
- `engine` asks for blobs through its service `Shelf`, which `store` provides. The engine never touches SQLite or a file.
- Dictionaries (event names, property keys, values where needed, distinct ids) are per dataset. Property keys are capped at 1,000 per dataset; the rest go to one overflow column and raise a warning. Event names are capped at 5,000. An event with a later name gets the id of `(other)` and carries its name itself, in a column of its own, so every report, goal and filter still finds it by its name. Only the list of `schema` shows those together, and says so. The names reports know by themselves (views and passive events) always get an entry.
- `dedupe` is keyed by `(dataset, uuid)`, partitioned by receive day, kept 30 days. Check and insert happen in the event's own transaction.
- An old segment is deleted only when no running query holds a directory version that lists it.
- No read transaction spans a query. Checkpoint at start, after each flush, after any commit that leaves the log longer than 64 MiB, and on `ResourceLimit`, then retry. A commit of one event adds about 20 KiB to the log, so waiting for a flush let it grow to 1 GB. Pages are moved without blocking queries (`PASSIVE`). Cutting the log (`TRUNCATE`) waits at most 20 ms for them; if that fails, the next try comes after 64 MiB more. All clients wait while the disk takes in what was moved, so doing it more often is worse: with a limit of 16 MiB one request in a hundred took over a second at 4,000 events a second, with 64 MiB about 50 ms. The reserve file has 128 MiB, because emptying the log can make the main file grow by as much.
- What the writer remembers of ids, visits, people and dictionaries is bounded over all datasets, by bytes (about 32 MiB) because clients choose how long texts are. The largest datasets are forgotten first, and only between two transactions: inside one, memory knows what the file does not yet. Properties of people and groups are the exception: they can be written at any time, so they are also written and forgotten within a transaction when it brings in more than half as much.
- A person or a group has at most 500 properties and 64 KiB of them, as much as one event. What does not fit is dropped, what was there stays, and ingest health counts it. Properties are changed in memory and written once for each commit, however many events change them. Without both rules one public key could give a person megabytes, and 4,000 small changes then kept every site waiting for 17 seconds.
- Memory that grows with the data: 12 bytes for each raw id ever seen, 10 bits for each event of the last 30 days (the filters of `dedupe`), and about 200 bytes for each segment. The rest has a limit or depends on the number of sites. Once a minute the heap gives free pages back to the system.
- Counts for ingest health stay in memory until the commit that has them succeeds. Upkeep writes them when no event does.
- Limits are in bytes as well as rows for the queue, group commit, MemTable, flush and merge. In the queue and the MemTable no dataset can take everything: one may have three times (queue) or four times (MemTable) what stays free. The one that is over its part gets 503, and the others do not notice.
- A batch that cannot be stored is split until the bad event is isolated, dropped and counted; it never blocks others.
- `bsqlite` keeps partial indexes up to date but never reads with one, so there are none: a query meant for one reads the whole table.
- Disk nearly full: empty the log and try again, because on a small volume it can be all that is in the way. If that does not help, refuse ingest with 503 while deletes and reads still work. A reserve file is released to make room, and made again before ingest goes on. Whoever finds the disk full first releases it: a change that a person makes (delete a site or a person, revoke a key) then runs once more by itself, so it works at the first try. With no free byte at all people can still sign in and tokens can read: the last use of a token is only noted in memory and written by upkeep, and a sign-in that cannot be written counts from memory (at most 1,000) until it can.
- A start works on a full disk. The log has to be written into the database before anything can be read, so a start that finds no room gives up the reserve, then a second small file (`bloodhog.db.spare`, 256 KiB) that is kept for the case that the last stop left no reserve. It then answers like a server whose disk filled up while it ran.
- Deleting a person rewrites the segments holding them, removes their id strings, and records a tombstone that is replayed after a restore. Tombstones are keyed hashes in `bloodhog.db.erased`, outside the database, because a restored database is older than the deletion. Keep that file when restoring. A database up to 512 MiB is rewritten afterwards so that no freed page holds old text.
- Backups: a checkpoint, then a copy of the database file while further checkpoints are held back, so ingest goes on and the copy is one moment. The copy gets its name only after `integrity_check` and after every segment and hot row in it was decoded. This replaces `VACUUM INTO` by a bundled `sqlite3`: a second program is not needed, and `integrity_check` alone does not see a damaged blob.
- The server makes a copy once a day in `data/backups` and keeps the newest two (`BLOODHOG_BACKUP_KEEP`); `bloodhog backup` makes one now. They are on the same disk, so they help against mistakes, not against losing the disk.
- A copy never takes the room that events need. It is made only when at least 256 MiB, or half the size of the database if that is more, stay free after it. Older copies go first if that makes the room; the newest one never does. Without room the log says how much is missing. On a disk that filled up all the same, every copy but the newest is deleted. Free space comes from `df`, once a minute, because Blood has no call for it. Where `df` cannot be read, a copy is made as before.
- The database, its log, its copies and every other file of the store have mode 0600 from their first moment, and a start corrects files that are open to others. Folders that the server creates have mode 0700. A volume without modes is left as it is.
- The salts of cookieless ids live in `bloodhog.db.salts`, are deleted with their day, and are never part of a backup. A backup would otherwise make old days linkable for good.
- `dev` keeps 30 days unless told otherwise. Retention removes whole months, with their visits and the people nobody saw since.
- Deleting a site removes its events, people and settings. The id of a dataset is never given out again.
- Schema migrations are numbered, run at start in a transaction, and refuse a database newer than the binary.

## Ingest

Paths: `/i` (neutral name for our own clients), `/i/v1/analytics/events` and `/i/v1/ai/events` (PostHog v1); `/batch/`, `/e/`, `/i/v0/e/`, `/capture/`, `/track/`, `/engage/` (v0); `/array/{key}/config` and `/config.js`; `/flags/` and `/decide/`; `/v1/events` (native, same shape as v1). Trailing slash optional. `GET /t.js?k=KEY` is the browser counter.

- Success is `200 {"status":1,"results":{}}`. Overload or full disk is `503` with `Retry-After`. Unknown key is `401`. A bad event inside a good batch is dropped, counted by reason and visible in ingest health. `not_stored` is the reason when nothing is wrong with the event but the database refused it; the log then says why.
- Bodies are sniffed (gzip magic, JSON, base64, form), never trusted by header. At most 20 MiB compressed and 64 MiB inflated, 64 KiB per event (1 MiB for `$exception` and `$ai_*`), with a cap on bytes in flight.
- The body decides the protocol, not the path. An event is `event`, `uuid`, `distinct_id`, `timestamp`, `session_id`, `window_id`, `view_id`, `device_id`, `source`, `release`, `consent`, `groups`, `properties`, `options`, `$set`, `$set_once`, `$unset`. Only `event` and the key are required. The PostHog name of each inside `properties` means the same; the outer one wins.
- At most 1,000 events per request. A property value keeps 24 levels, 200 items per list and 8 KiB per text (whole texts for `$exception` and `$ai_*`). Whatever looks through a text passes over it once.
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
- Engine results are typed (`core.Report`); only `Report.answer` turns them into a table. A breakdown keeps 1,000 values and one `(other)`. Values of visits (`web`) are ranked by visitors and page loads without one together, or by views where nobody is told apart: a value is never placed behind smaller ones because its visitors are not known.
- Overlaps of fewer than 10 people show as `<10`.
- Users and sessions counted without naming an event come only from events a person caused: not passive ones, and none sent by a server. A site that has only such events gets a note.
- A payment is one `(event name, txn)` over all history, chosen before filters: the trusted one, else the earliest.
- **A goal counts in a range, and in a day of it, when its event happened there**, in every number and list, however long before the visit began. So `converted` of `web` and `sessions`, the lists, the sources of a goal, `measure` `conversions`, `overview` and the table of goals have the same number for the same range. A goal is in the row of its visit, also when that began before the range: such a visit adds its goal and nothing else, because its visitor, views and time belong to the day it began. A goal without a visit of its own goes to the person's last visit up to 30 days before the range, and without one it stands for itself, under the values its event has. So a row can have more goals than visitors. A rate is the share of those counted beside it, so such a row has none (`–`, or empty in answers), never more than 100%. A filter or split by a field of events, such as `page`, is about the pages of the visit in `web` and about the event of the goal in a trend, and there the two differ.
- A visit belongs to the period it began in. An event without a session, such as a payment sent by a backend, gets the source of the person's last visit up to 30 days before.
- Splitting visits by page puts a visit under every page it saw, so the rows add up to more than the total.

- Days, weeks and months use the site's time zone with explicit boundaries, so 23 and 25 hour days are right. Cross-site answers use each site's own days and say so.
- Bots and internal traffic are excluded by default and counted in a note.
- Funnels are ordered, with a conversion window. Equal timestamps go in step order; the first of two step-1 matches is kept. One event serves one step. A person who can finish only from a later step 1 counts as finished. A group is the value at step 1.
- Retention defaults to first-ever, at day 1, 7 and 30; a period that no cohort with anybody in it has finished is empty, not 0%, also in the average of everybody. A share of nobody is not known, on pages and in answers. `where` applies to the first event too. Retention and lifecycle leave out ids that change every day, with a note.
- **A goal counts each visitor once, and each page load without a visitor once.** A page load has no visitor on a site in `views` mode, when no address arrived, and on a cookieless site for events of an earlier day. The rule is the same whoever else is known in the range, so a number never falls because one visitor becomes known. The rate is the share of all visitors and of the page loads with a view and no visitor, together. `measure` `conversions` and the column `converted` follow it, and so do `overview`, the list of sites and the page of a site; `users` counts people only, and a note says how many matching events that leaves out.
- `overview` counts everybody who was active, also in an app without pages or visits. Its conversions are about the goal `convert`, which each site maps to its own event; presets do that.
- Reports about visits and views (`sessions`, `web`) read them in batches of some days, newest first, and keep only sums and who was counted. So their memory grows with visitors and values, not with visits or page loads: 2 million page loads in a year take about 0.4 seconds a report on an Apple M5 Max and stay inside the limit. Page loads of a very busy day are split by their ids. A goal without a visit of its own goes to the person's last visit, also when that is in an older batch; the 30 days before the range are read only while such a goal is left. Three things need more: values past the first 1,000, which are read twice; a goal with a condition on the visit, such as its channel, for which all visits stay in memory; and other kinds of report that filter or split by a field of the visit.
- Several splits of the same visits share every pass over the events (`engine.run_splits`), and a pass remembers which visit an event belongs to, so the next one does not read the ids again. The page of a site asks this way: 12 months of 2 million page loads take about 2 seconds for the whole page. When all splits together need more memory than one query may have, they run one after the other. A list on a page only says how many values it leaves out, so it does not ask for the `(other)` row and saves the second reading.
- Admission: two queries at once, 20 seconds and 256 MiB each (`BLOODHOG_QUERIES`, `BLOODHOG_QUERY_MB`). That includes what a query is given: people, their properties, names and events that are in no segment yet. The next ones wait up to 5 seconds and are then told to come back. Queries run in a pool separate from ingest. Cardinality is capped at top N plus `(other)`.
- No SQL over events in the first release; raw export is available instead.

## Access

- First run prints a one-time setup token (or takes `BLOODHOG_SETUP_TOKEN`). Without a user, each start prints a new one and the old one stops working. No default password.
- Passwords use argon2id. Session and API tokens are random and stored only as BLAKE3 hashes. Cookies are `__Host-`, HttpOnly, SameSite=Lax. Cookie-carrying writes need a same-origin check.
- Only a signed-in user makes, lists and revokes tokens and changes users: a token can never make another one. A token never gives more than its user has, now or later. Nobody has `persons:read` until it is granted by name, not even the first user.
- Sign-in is limited to 10 tries a minute for each address, then answers 429. Choosing and changing a password count as well, because each costs the same hash. Asking for a link has its own limit: 5 at once, then one a minute.
- A link that sets a password works once, holds 256 random bits and is stored only as a hash. Looking at its page does not use it up, because mail programs open links. A new password ends all sessions and all links of the user. A sign-in is written in a transaction that looks at the password hash again, because checking it takes long enough for a change to come in between. API tokens stay, because they belong to machines and are listed where they can be revoked.
- `Forgot your password?` does the same work for every address: it writes down that somebody asked, and the mailer looks later whether there is such a user. So neither the answer nor its time tells who has an account.
- Mails, tests of them, and everybody's own choices need a signed-in user like tokens do, and MCP has no tool for them: a stolen token must not be able to send mails.
- Tokens carry scopes and a site list. Person data needs `persons:read`, separate from every role. The default agent token can read reports and add annotations only.
- A site that is linked to sites the caller may not see says only that there are some. A link group is named after one of its sites, so its name is hidden then, too.
- Destructive operations return a preview and a confirm token first. Every write lands in the audit log with the token's name.

## Agent surface

Eight MCP tools: `overview`, `query`, `events`, `schema`, `sites`, `sites_write`, `flags`, `flags_write`. `ops.SERVED` lists those that have a handler; until the flags engine exists the last two are left out of the tool list, `/api/v1/ops` and the CLI, and `/flags/` answers like a project without flags. A caller sees only the tools its scopes allow. Same structs as `/api/v1/*` and the CLI. In `sites_write` and `flags_write` an empty list changes nothing and `clear` empties a setting by name, because a command line cannot tell an empty list from an absent one; goals are `NAME=EVENT` with optional conditions. MCP is stateless over `/mcp` (2025-06-18, 2025-11-25, 2026-07-28) with a bearer token; `bloodhog mcp` bridges stdio. Errors say what to send instead.

## Server

- One reactor thread, and two worker pools: ingest (32) and everything that reads (6), so a slow report never delays an event. A worker needs a place to parse a body and waits for the commit after it left that. There are two places for bodies up to 1 MiB inflated and one for larger ones, so a small body never waits for a large one; larger ones are read and stored in parts of 4 MiB. Each request gets its own answer from the commit that holds it.
- `/healthz` says the process answers. `/readyz` says it can store: it is 503 before the first round of upkeep and while the disk is full, from the first event refused for that.
- **No key gets more than its share.** Public keys are in every page, so anybody can send with one, and whatever costs the most is what an abuser sends. The rule is the same for everything a request uses: whoever used the least goes first, and nobody can take all of it. It holds for ingest workers (a key has at most three quarters of them, and large bodies a quarter), for places to parse (by time spent), for bytes on their way (by address), for the queue and the thread that commits, and for the MemTable (see Storage). Keys are looked for in the first and last part of a body before it is parsed; requests whose key does not show there share one line. Bodies that inflate to more than 1 MiB count apart from the small ones of the same key, so the abused site itself keeps recording too. `tests/e2e/fair.test.mjs` sends the worst bodies known.
- Bytes are counted after they are inflated: 8 MiB a second for each address with bursts of 256 MiB, and 32 MiB a second for each public key with bursts of 512 MiB. A request is read before its bytes are known, so the next one pays. Bodies up to 64 KiB still pass when a key is over its limit, for as much again. An app that was offline for days sends a few batches of some MiB, far below both.
- Limits: 100 requests a second for each client address with bursts of 400, 2,000 a second for each public key with bursts of 10,000, 128 MiB of bodies in flight. Refused ones get 429 or 503 with `Retry-After`. Requests with a secret key have only the limit of bytes, because the servers of an app share one address.
- `X-Forwarded-For` is the only source of a client address. Without a proxy that sets it there is no limit by address, no country and no cookieless id, because `pkg/http` does not tell the address of a connection. A site that counts visitors then counts views: its page loads are told apart by `view`, so views, pages, sources and goals stay right, and a note in every answer, on the site's page, on its install page and once in the log says what is missing. Such events carry the warning `no_address`.
- On SIGTERM it takes no more connections, finishes open requests for up to 5 seconds, ends the pools, then the jobs, and closes the store last.
- A second server on the same data waits for the lock (`BLOODHOG_LOCK_WAIT_S`, 60) and listens only then.
- Settings come from the environment, and the options of `serve` win: `PORT` or `BLOODHOG_PORT`, `BLOODHOG_DATA`, `BLOODHOG_URL`, `BLOODHOG_SETUP_TOKEN`, `BLOODHOG_PROXY_HOPS`, `BLOODHOG_COUNTRY_HEADER`, `BLOODHOG_SECURE_COOKIES`, `BLOODHOG_LOCK_WAIT_S`, `BLOODHOG_INGEST_WORKERS`, `BLOODHOG_QUERY_WORKERS`, `BLOODHOG_QUERIES`, `BLOODHOG_QUERY_MB`, `BLOODHOG_IP_PER_SEC`, `BLOODHOG_IP_BURST`, `BLOODHOG_KEY_PER_SEC`, `BLOODHOG_KEY_BURST`, `BLOODHOG_BACKUP_KEEP`, `BLOODHOG_NIGHTMAIL_KEY`, `BLOODHOG_MAIL_FROM`, `BLOODHOG_NIGHTMAIL_URL`. A value that cannot be read stops the start and is named, but the key is not repeated.

The CLI reads its address and token from `BLOODHOG_URL` and `BLOODHOG_TOKEN`, or from the file `login` writes with mode 0600. Secrets come from a hidden prompt or stdin, never from the command line. It exits with 0 when the server did it, 1 when the server refused, and 3 when there was no usable answer.

## Email

- Optional, through the API of Nightmail and nothing else. SMTP would need a second client and a password with more rights. Without `BLOODHOG_NIGHTMAIL_KEY`, `BLOODHOG_MAIL_FROM` and `BLOODHOG_URL` it is off, and pages and commands say in one line what is missing (`MailSetup.text`).
- Links use `BLOODHOG_URL` only. The `Host` header comes from whoever asks, and a link made from it would send the secret there.
- **Outbox.** A mail is a row of `mail`, written in the transaction of what it tells about, so neither exists without the other. One task sends them one after the other; no request waits for it except the test. The secret of a link is in a small table of its own, and the text has a placeholder: a row with a long text spreads over pages that cannot all be overwritten. At the end the secret is overwritten and deleted, the texts are emptied, and the log of the database is cut. A link ends with its mail when that is given up, and a mail with its link when that ended first, such as after an owner set a password by hand. Only when the service cannot say whether it sent a mail before does the link stay.
- Each mail has one `Idempotency-Key` from the start and the same body at every try. The service then sends it once, also when its answer was lost or the server was killed in between.
- `courier.blood` turns every answer into one of three: taken, later, never. Later is what can change by itself (429, 5xx, `IDEMPOTENCY_IN_PROGRESS`, no connection) or what the owner can mend (401, 402, 403: the key, the sender, the balance). Waits double from 30 s to an hour, and `Retry-After` can only make them longer; it holds up all mails, because it is about the key. Each error has its fix in words. The key, the secret of a link and the address that ends mails are taken out of whatever the service said, before it is cut to length.
- TLS is Blood's own client: 1.3 only, roots of the system, names and dates checked, no redirects. Blood calls it unaudited, and the documentation says so. No setting weakens it. Plain HTTP is allowed to a loopback address, for tests.
- **Weekly summary.** Off until a user asks for it. `mail_choice.week` holds the last week that was dealt with and is moved forward in the transaction that writes the mail, so a week is sent once, whatever restarts or runs twice. Whose report fails is tried again every hour until Wednesday night, and keeps nobody else waiting.
- **Alerts.** Off until a user asks. The rule is in `pkg/ops/silence.blood`: quiet for two hours while this server ran, and never quiet in these hours on the last seven days (20 events or more each day). A threshold in hours alone would either wake people for small sites every night or notice a shop too late. `quiet` holds the sites that were reported, so each is told once, and once when it is back. `dataset.heard` is the last sign of life: for each event the earlier one of its own time and its arrival, and of these the latest. The time alone can lie in the future, and the arrival alone would take an old event from a phone that was offline for a site that is back.
- The link that ends a kind of mail is a keyed hash over the user and the kind. It is stored nowhere, needs no sign-in and can do nothing else. `POST` ends it without the check for the same origin, as RFC 8058 wants, and `GET` only shows a button.
- Subjects and names are one line, and everything goes to the service as JSON, so nothing from outside can add a header. HTML is escaped in one place, `letter.escape`. The mark in the mail is drawn with a table cell, because many programs hide pictures from elsewhere.

## Pages

- Addresses: `/` (all sites), `/sites/{site}`, `/sites/{site}/install`, `/sites/{site}/settings`, `/new`, `/reports`, `/settings` (API tokens), `/settings/people`, `/settings/email`, `/settings/account`, `/setup`, `/login`, `/forgot`, `/password` (from a mail), `/unsubscribe` (from a mail). Range, filters, environment and the chosen number are in the query string, so every view can be kept and shared. `/ui/...` answers parts of a page to its own script.
- The query pool answers them, so a page never delays an event. Pages call `pkg/ops` like an agent does, with the rights of the signed-in user. `pkg/ops/board.blood` adds what an answer in text cannot give: several reports in one slot, where a refused one costs only its own panel and those that differ only in how they are split are read together, and typed facts about a site.
- **Every page is complete without a script.** Links and forms do everything; each chart has its numbers as a table. The module (93 KB packed) adds four parts: values of a chart by pointer and arrow keys, the live panel, finding a site while typing, and a sign that a page is loading. Copy buttons come from blood-web.
- A form posts to its own page and is refused unless `Origin` or `Sec-Fetch-Site` says it comes from there. When it worked the reader is sent on; when not, the page returns with what was typed, except a password. Deleting a site and making a key ask once more with the confirm token of `sites_write`.
- The content policy allows only files of this server: no inline script or style, no frame, no form to elsewhere. The module needs `wasm-unsafe-eval`. So a place on a chart is an SVG attribute or a class, never a style. A page with a new secret is not compressed. Files have the hash of their content in the address and are kept for a year.
- Text from outside is escaped by blood-web, or by `charts.esc` in the markup of charts and lists. No other markup is inserted.
- A site in `views` mode says "views" everywhere, and has no visitors, visits, bounce rate, funnel or retention to click on. A site whose events have no page views, such as a backend, has no panels for sources, pages and devices. Countries appear only once one is known. Views without anybody, because no address arrived, look like a site in `views` mode, with the reason above the numbers. Where only some visitors are known the lists count "visitors or views". What a site is follows only from answers that came: one that failed is shown as failed in its place and never makes the page leave a panel out.
- A phone 320 px wide shows every range to choose. A table wider than its box fades out on the side where it goes on, because a box that ends between two columns looks complete.
- A list shows its 10 largest rows, by the number it shows, and says how many more there are; the live panel shows 5. The page tells the engine which number that is (`Ask.by_views`), and the engine counts how many values have one (`Visits.sized`), because the page only sees the first 1,000. For the same reason the sources of a goal are chosen from all values by the engine (`Visits.best`), so a goal that came from a small source still has it. In a list a number is never cut, because a number without its end is a wrong number: its column grows and the name beside it gets shorter. The title of the column that says what is counted takes two lines rather than lose its end.
- The list of all sites gives up columns in steps as the window gets narrower: events, then visits and errors, then views, rate and the last event, then conversions, then revenue. Each step has room for numbers of eight digits, sums in two currencies and a font as wide as Verdana, because the fonts of Linux are wider than those of a Mac.
- One of something is said in the singular, on pages and in answers: `core.noun` gives the word.
- One query takes 10 goals, so the page asks for more in several. A goal whose answer failed shows `–`, never 0.
- The last point of a chart is dotted when its period is not over, and so is the last point of the period before, which ends at the same time of day. Changes have no colour, because more is not always better.

## Client side

- The counter is hand-written JavaScript, because a WASM one measured 15 times larger. It handles SPA routes, bfcache, page leave, consent, GPC, sessions in `localStorage`, retries with stable event ids, errors, and `data-bh-event`. It uses `fetch` with `keepalive`, not `sendBeacon`. Storage names include the site key. It never writes a cookie, so subdomains are joined by a login only.
- **The page knows its id mode before anything runs.** The key is in the address of the script (`ORIGIN/t.js?k=KEY`), so the server answers with the program for that site, called with its mode and the places its goals name. A setting in the tag could disagree with the server, and asking first would cost a request and leave a time without a mode.
- There are two programs from one source. The one for `views` has no code for storage, ids, consent or errors: the build removes it, and a test reads the result for such words.
- `/t.js` may be kept for 10 minutes and has an `ETag`, so a new mode or goal is everywhere after that. It has no fixed version with an `integrity` hash, because its text depends on the site's settings.
- **The tag cannot hold up the page.** Every `<script src>` delays the page's `load` event until the server answers, also with `async`, and brings it the cookies of the whole domain. So the tag is a line of inline code that waits with `fetch` and then runs the script with `import` from the browser's cache. Neither sends cookies to another host, and a failure of either is caught, so the page's own error reports stay clean. `import` alone would delay `load` in WebKit. Loading after `load` would lose whoever leaves a slow page early. No request says which page it comes from: a site with an open referrer policy would send the whole address with its query, which the body leaves out on purpose. So `fetch` asks for `no-referrer` and the tag has the same as an attribute, for `import` takes no options (WebKit still names the host there). Pages whose policy forbids inline code get a `<script async crossorigin="anonymous" src>`, and the guide says what that costs.
- A script that `import` runs has no element. It takes its options from the inline tag that holds the key, and its address from its own stack.
- A view that a reload, the back button, the browser's page cache or a route change began does not name the source again.
- `docs/install.md` is the guide, and `tests/e2e/install.test.mjs` runs its commands and server examples.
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
- **Source**: referrer domain and UTM fields of the view itself. A view reached from the same site has no `entry`, so it never counts as direct. What is said later about a view, such as its time, carries the source too, because there is no visit to look it up in. posthog-js reports the first page's referrer on every page, so with it only the session's entry page has a source.
- Events that only say who somebody is (`$identify`, `$set`, `$create_alias`, `$groupidentify`) are dropped with the reason `views_only`.
- **Traits of the browser** that an SDK adds by itself (time zone, language, sizes, exact versions, model, title of the page) are not stored: together they can tell people apart. Of the properties that begin with `$` only those stay that say what happened, such as errors and web vitals. Browser, system and kind of device stay as names. What the app itself puts on an event is the app's business.
- **Reaching a page or an app**: a goal may name a place instead of an event: `/play`, `/docs/*`, `store.example/app/7` or `steam://run/7` (`core.is_link_target`). A click on a link that matches, same-site or outbound, sends an event with that name and the source of the view it left, once for each view and place. The link's real address is not sent. This works in every id mode. So `source -> /play` is counted on the page that holds the link, and the target needs no tag. Arrivals from elsewhere on an untagged target are not counted, and answers say so. A site can also name an event as its goal.
- **Time** is optional and off unless turned on: engaged time only (page visible, and input in the last 60 seconds), sent on hide and every 60 seconds as `$pageleave` with the `engaged_ms` since the last one. `data-time` on the tag turns it on, because it belongs to a page and not to a site. It needs the tag on the page being timed.
- Time is a mean for each visit elsewhere and for each view here, because there are no visits.
- Answers say "views", never "visitors" or "users". Queries that need an actor (uniques, retention, multi-page funnels, overlap, lifecycle, link groups) are refused for these datasets with the reason, and cross-site answers leave them out of such measures with a note.
- PostHog SDKs work by changing their host.

## Release and deploy

- `scripts/build.sh DIR` builds what a release holds into one folder. That is one program: the files of the pages and the browser counter are generated sources (`app/assets/files.blood`, `pkg/wire/tracker_js.blood`) and compiled in, so there is no folder of assets that could be missing or of another version. The Dockerfile copies the folder to `/opt/bloodhog`.
- Images are built, smoke-tested and published to ghcr.io by GitHub Actions, on native amd64 and arm64 machines. Servers only pull; they never compile. The end-to-end tests run with the program taken out of the image, and the image that is published is the one that was tested, not a second build.
- `BLOOD_CPU=generic`, because Blood's own default dies with SIGILL on servers without AVX2 or ARMv8.2. The compiler's archive is checked against a hash in `scripts/install-blood.sh`.
- The image is `debian:trixie-slim`, runs as 10001:10001 and works on a read-only disk without capabilities. It has `sqlite3` for whoever has to look into the database; bloodhog itself does not use it.
- A push to `main` that passes every check publishes an image tagged `sha-` and its commit, then moves the `production` branch to a commit whose compose files pin that image by digest. Coolify watches `production` through its signed push webhook, so a failed build never deploys and no Coolify credential is stored in GitHub. There is no `latest` tag.
- `production` holds the compose files, `.env.example`, the licence and `docs/self-hosting.md`, and no source. A push that brings workflow files needs a permission that `GITHUB_TOKEN` cannot have, and a small branch shows at a glance what runs. Each release is one commit on top of the last one and names its source commit, so nothing is forced, and an old run cannot undo a newer release.
- Everybody can run the branch `production`, not only its owner. On other branches the compose file builds the image, and no file names a registry or an owner.
- GitHub starts no workflow for a push made with `GITHUB_TOKEN`, but sends the repository's webhooks. GitHub documents the first and not the second, so the first release has to be watched.
- Before `production` moves, the release checks that anyone can pull the image, because a new package on ghcr.io is private. Forks release only when their owner turns it on. Pull requests get a token that can only read.
- The old container stops before the new one starts, because there is one writer. The new one waits for the data lock. Rolling back is moving `production` to an earlier commit, unless a migration ran.
- A container can join a network that exists already under a stable alias (`BLOODHOG_NETWORK`, `BLOODHOG_ALIAS`), for hosts with a proxy of their own. On Coolify that network is `coolify` unless another one is named.

## Operating limits

Exactly one replica. `blood run bench/engine --release -- 5000000` measures the engine alone: 5 million events take 105 MiB, and a report over all 60 sites takes 37 to 153 ms on one core of an Apple M5 Max. Comfortable to about 25 million events on a small VPS; that figure is an estimate until measured there.

`blood build bench/store --release` gives a program that measures ingest through the whole store: dictionaries, dedupe, people, visits and `synchronous=FULL`. On an Apple M5 Max it stores 105,000 to 121,000 events a second in batches of 1,000, and 60,000 a second when 32 clients send one event each. macOS does not wait for the disk's own cache as Linux does, so a server will be slower for small batches. `scripts/crash-store.sh` kills it again and again and checks that every promised event is there once.

Memory of the whole server on macOS, at 2,000 events and 4 queries a second from 20,000 people for 30 minutes (3.6 million events): 82 to 112 MB from the first minute to the last, measured with `MallocLargeCache=0`, which stops the system from keeping freed blocks for later. With its default macOS counts those as well, and the same run rose from about 200 to about 250 MB. A query takes more for a moment, up to its own limit, and each new person adds to what stays (see Storage). Not measured on Linux yet.

bloodhog is an independent project. It is not affiliated with or endorsed by PostHog.
