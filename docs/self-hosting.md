# Running bloodhog

One container, one volume, no other service unless you turn on [email](#email). Exactly one copy may run on a volume: a second one waits for the first to end.

You need Docker with Compose 2.24 or newer, on amd64 or arm64. 1 GB of memory is enough to start; big reports take up to 256 MB each, two at a time. The disk holds the database, two copies of it, and 128 MB in reserve.

- [Start](#start)
- [First login](#first-login)
- [A proxy in front](#a-proxy-in-front)
- [Live flag updates](#live-flag-updates)
- [Countries](#countries)
- [Coolify](#coolify)
- [Your own account](#your-own-account)
- [Change many sites at once](#change-many-sites-at-once)
- [Email](#email)
- [Backup](#backup)
- [Restore](#restore)
- [Upgrade and going back](#upgrade-and-going-back)
- [When something is wrong](#when-something-is-wrong)
- [Releases from your own repository](#releases-from-your-own-repository)

## Start

The branch `production` holds the compose files with the newest image that passed every check, named by its digest:

```sh
git clone --branch production --single-branch https://github.com/nearbycoder/bloodhog.git
cd bloodhog
docker compose up -d
```

It listens on `127.0.0.1:8080`, so only the machine itself can reach it until a proxy is in front.

Settings go into `.env` beside the compose file. [`.env.example`](../.env.example) lists all of them; none is required.

To build the image yourself, clone the main branch and run `docker compose -f deploy/docker-compose.yml up -d --build`. That needs about 4 GB of memory.

## First login

There is no default password. While there is no user, each start writes a new setup token to the log:

```sh
docker compose logs bloodhog | grep 'setup token'
```

Use it once to make the first user, who owns the installation. Open the address of the server in a browser: it asks for the token, your email address and a new password, then helps you to add the first site. Without a proxy yet, `http://127.0.0.1:8080` on the machine itself works in Chrome. Safari refuses the sign-in cookie without HTTPS and shows the sign-in page again; put `BLOODHOG_SECURE_COOKIES=0` into `.env` to try it there, run `docker compose up -d`, and take the line out once a proxy is in front.

The same from the command line, which asks for the token and the password:

```sh
docker compose exec bloodhog bloodhog login http://127.0.0.1:8080 --setup --email you@example.com
```

You are now signed in inside the container, until it is replaced. After that, leave out `--setup`. Make a site and send an event:

```sh
docker compose exec bloodhog bloodhog sites-write create my-app --preset saas --domains example.com
docker compose exec bloodhog bloodhog capture hello --url http://127.0.0.1:8080 --key THE-PUBLIC-KEY
docker compose exec bloodhog bloodhog overview
```

You can also choose the setup token yourself with `BLOODHOG_SETUP_TOKEN`. Remove it afterwards; it does nothing once there is a user.

Nobody may read data about single people until it is granted by name, not even the owner:

```sh
docker compose exec bloodhog bloodhog members set you@example.com --as you@example.com --grant persons:read
```

## Your own account

```sh
bloodhog account name 'Ann Example' --as you@example.com
bloodhog account sign-ins --as you@example.com
bloodhog account end ID --as you@example.com        # or --all
bloodhog members withdraw eve@example.com --as you@example.com
```

The list of sign-ins says when each began and when it ends. The server does not keep the browser or the address, so it cannot say which device it was. The last line takes back an invitation that nobody has used yet: its link stops working.

## Change many sites at once

`update`, `archive` and `restore` take several sites: `a,b`, `tag:NAME` or `'*'`. The first call says what would change, the second does it with the token from the first:

```sh
bloodhog sites-write update tag:docs --keep-days 400 --add-tags small
bloodhog sites-write update tag:docs --keep-days 400 --add-tags small --confirm TOKEN
```

A shorter `--keep-days` says how many events it deletes, also for one site. They are deleted after the next midnight UTC, whole months only.

## A proxy in front

bloodhog speaks plain HTTP. A proxy has to end TLS, because the sign-in cookie works over HTTPS only. The proxy must

- pass the `Host` header on,
- **add** the visitor's address at the end of `X-Forwarded-For`. This is the only way the server learns it. Limits by address, countries and the daily ids of visitors without consent need it.
- accept bodies of 20 MB,
- close idle connections after less than 120 seconds.

`BLOODHOG_PROXY_HOPS` says how many proxies add to that header: 1 for one proxy, 2 for a CDN in front of it. If the number is too high, visitors can invent their address. If it is too low, everybody has the address of your CDN.

Set `BLOODHOG_URL` to the address people use.

**On the host**, point the proxy to `127.0.0.1:8080`. For Caddy:

```
stats.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

For nginx, inside `server { ... }`:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 20m;
}
```

**In a container**, let bloodhog join the network of the proxy. Put this into `.env`:

```sh
BLOODHOG_NETWORK=proxy
BLOODHOG_NETWORK_EXTERNAL=true
BLOODHOG_ALIAS=bloodhog
```

`proxy` stands for the name that `docker network ls` shows. The network must exist. The proxy then reaches the server at `http://bloodhog:8080`, and that name stays the same when the container is replaced. Choose another alias if two installations share a network.

## Live flag updates

Bloodhog uses HTTP server-sent events (SSE) for live flags. The same container handles the dashboard, SDK requests, streams and storage. Keep the existing single-writer volume. Do not start a second process on the same SQLite file for reads. The server already runs report readers in a separate pool. Flag decisions come from an in-memory copy of committed settings.

With Coolify or another proxy, forward `/flags/`, `/flags/live/`, `/flags/revision/`, `/decide/` and `/flags.js`, including query strings. Allow the no-trailing-slash forms. Forward `Origin` and `Host` as well as the usual forwarding headers. Avoid caching decisions and revisions. The SDK module and counter have a short public cache lifetime. The stream should deliver its first message immediately, remain open and send a heartbeat every 15 seconds. Disable buffering and response compression on that route if an intermediary collects messages before forwarding them.

If needed, put this extra location next to the nginx example above. Use the same upstream and forwarded headers as the rest of your installation.

```nginx
location ~ ^/flags/live/?$ {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 65s;
    gzip off;
}
```

Test through the public hostname with an environment's **public** key.

```sh
curl -N "$BLOODHOG_URL/flags/live/?token=$BLOODHOG_KEY"
```

An initial `data:` line contains a revision. Change a flag in the matching environment and look for a different revision. If the first message arrives only on disconnect, check proxy buffering. A missing or revoked key cannot subscribe. The stream never carries targeting fields, flag values or payloads.

The service caps open flag streams at one third of the connection limit, with an upper bound of 4,000. The counter shares one stream per active tab and releases it while hidden. The browser and server watchers fall back to small revision requests on stream failure. Keep enough file descriptors for the proxy and server at peak traffic.

**Plan for a rollout.** Each watcher opens a stream and evaluates a batch. On an edit, active players check again. Heavy games can also send exposures. Keep the proxy's forwarding chain accurate so each player has their own address budget. By default one public key allows 2,000 requests per second with a burst of 10,000. One address allows 100 per second with a burst of 400. During a burst flag requests can use up to 90% of those rates and bursts, rounded up. Event delivery can use the whole budget when flags are quiet. The byte limits still apply to all traffic.

An HTTP `429` includes `Retry-After` in seconds. Running watchers retry failed evaluations and use safe defaults while they have no decision. A quick series of changes can be combined. If regular rollouts are throttled, check the real client address and event volume first. Size `BLOODHOG_KEY_BURST` for simultaneous refreshes and `BLOODHOG_KEY_PER_SEC` for sustained use. Use the [mixed workload test](https://github.com/nearbycoder/bloodhog/blob/52c46b77f2fd131cd7a0759090a2ed5ac613c887/docs/DESIGN.md#mixed-errors-and-flag-workload) on a machine like the deployment before raising them.

### Concurrent uploads

Event batches, source maps and other buffered requests share a 128 MiB body budget. Large requests leave 64 KiB for small operations. The server reserves the declared length before accepting a body. Chunked requests reserve room for both the encoded and decoded body at the route's maximum size, plus framing. A proxy or client that knows the length can send `Content-Length` to use less of the budget. Interrupted reads release their reservation on slot reuse or after the two-minute request deadline. A job already handed to a worker keeps its reservation until it finishes.

If uploads often receive HTTP 503, limit concurrent source-map uploads first. With enough memory, set `BLOODHOG_BYTES_IN_FLIGHT` in bytes. Its default is `134217728` and the minimum is `42074112`, enough for one maximum-size chunked event batch and the small-request reserve. Allow additional memory for query workers, decompression and the database cache.

## Countries

Each event of a visitor gets a country, worked out from the address in `X-Forwarded-For` with a table that is part of the program. No other service is asked and nothing has to be set.

- **What is kept** are two letters on the event, such as `DE`. The address itself is used for that, for the limits and for the daily id, and is never written to the disk or the log. Copies of the database have the two letters too.
- **How right it is.** The table agrees with other free ones for about 95 of 100 IPv4 addresses. A VPN shows the country of the VPN, or what its operator says about it. Private and reserved addresses have no country.
- **A header of your CDN** wins if you name it, such as `BLOODHOG_COUNTRY_HEADER=CF-IPCountry`. Only name one that your CDN always sets itself, or visitors can choose their country. When it says `XX`, the table is asked. `T1`, which stands for Tor, means no country.
- **Off:** `BLOODHOG_COUNTRY=off`. Then no address is looked up. A header still counts, and so does what a backend [names itself](https://github.com/nearbycoder/bloodhog/blob/52c46b77f2fd131cd7a0759090a2ed5ac613c887/docs/install.md#servers-scripts-and-command-lines). Events that are stored already keep their country.
- **Events before this version**, or before you turned it on, stay without a country. Their address is not known any more.

**A newer table** comes with a newer release. The log says at each start from which day it is: `countries come from the table of 2026-12-25`. Addresses move slowly, so a table some months old is good enough. If you build the program yourself, `node scripts/build-geo.mjs` fetches the newest one, compares its hash, refuses it when it looks wrong, and writes `pkg/geo/table.blood`. Build again after it.

**Licence of the data.** The table is `user-country` of [ip-location-db](https://github.com/sapics/ip-location-db), dedicated to the public domain under the PDDL 1.0. You need not name it anywhere. Its makers build it from the statistics of the five address registries, from public routing tables and from lists in which network operators say where their addresses are used. They say that many of those lists name no licence of their own.

## Coolify

Use a **Docker Compose application from this Git repository**, not a pasted compose file: only the first can follow a branch.

1. New resource from the Git repository, branch `production`, build strategy **Compose**, base directory `/`, Docker Compose location `/docker-compose.coolify.yml`.
2. In **Environment Variables**, set `BLOODHOG_URL` to `https://stats.example.com`. Every other setting of `.env.example` works here too.
3. In **Domains**, give the service `bloodhog` the address `https://stats.example.com:8080`. The port is that of the container; visitors use 443.
4. Deploy, and read the setup token in the logs. Then open `https://stats.example.com` and sign up with it.

The container joins the network `coolify` under the name `bloodhog`. If your own proxy handles the traffic instead, leave Domains empty and set `BLOODHOG_NETWORK` to the network of that proxy. It must exist before the deployment.

**Deploy each release by itself.** If the repository is connected through a GitHub App in Coolify, there is nothing to do. Otherwise open **Webhooks** in Coolify, copy the GitHub address and set a secret. In the GitHub repository choose Settings, Webhooks, Add webhook: that address, content type `application/json`, the same secret, only the push event. GitHub calls it for every branch, and Coolify acts on `production` only.

Coolify pulls the new image first, then stops the old container and starts the new one. That is a gap of a few seconds, in which clients get an error and send their events again.

If a deployment stops with `error from registry: denied`, the server has a saved login for ghcr.io that GitHub no longer accepts. It is sent for public images too. Renew it with `docker login ghcr.io`, or remove it with `docker logout ghcr.io` if nothing else on the server needs it.

## Email

The [README](https://github.com/nearbycoder/bloodhog/blob/52c46b77f2fd131cd7a0759090a2ed5ac613c887/README.md#email) has the steps for Nightmail. You need `BLOODHOG_NIGHTMAIL_KEY`, `BLOODHOG_MAIL_FROM` and `BLOODHOG_URL`. While one is missing, no email is sent, and **Settings, Server** and `bloodhog mail status` name the one.

**Compose:** put them into `.env` beside the compose file and run `docker compose up -d`. A sender with a name needs no quotes: `BLOODHOG_MAIL_FROM=bloodhog <hello@example.com>`. **Coolify:** the fields are under **Environment Variables**. Fill them in, lock the key so that nobody can read it there again, and deploy.

```sh
docker compose exec bloodhog bloodhog mail test you@example.com --as you@example.com
docker compose exec bloodhog bloodhog mail status --as you@example.com
docker compose exec bloodhog bloodhog members set eve@example.com --invite --as you@example.com
docker compose exec bloodhog bloodhog mail mine --weekly on --alerts on --errors on --tz Europe/London --as you@example.com
```

**Links.** An invitation works once, for 7 days, and a link for a new password once, for one hour. The sign-in page answers the same whether or not somebody has the address. One address gets at most 3 links an hour, and one client can ask 5 times at once and then once a minute. A new password ends every session of that user. API tokens go on working, so when somebody else knew the old password, revoke the tokens you do not know under **Settings**. Whoever had a password gets a mail when it was changed, also by an owner. Somebody who may not sign in cannot be invited; `bloodhog members set EMAIL --enabled --as YOU` lets them in again. When the owner has lost the password and email is off, another owner has to set a new one.

**The summary** covers Monday to Sunday in the time zone the user chose, and is sent on Monday from 8:00. If the server was off then, it is sent until Wednesday, and after that not at all. It lists only sites that the user may see, and none is sent for a week in which nothing happened. The first one comes on the Monday after it was turned on.

**[Error alerts](https://github.com/nearbycoder/bloodhog/blob/52c46b77f2fd131cd7a0759090a2ed5ac613c887/docs/errors.md#production-error-alerts)** are off by default. Every five minutes a shared scan checks the last 15 minutes of normal production traffic for subscribed users. It looks for regressions or ten or more occurrences of one active issue. Each person gets at most one email an hour covering sites they can see. Nightmail receives counts, a time window and an authenticated dashboard link. The site names, messages and stack traces stay out of these emails. Use `mail mine --errors off` or unsubscribe from one of these emails to stop them.

**A site outage alert** is sent when all of this is true:

- For two hours or more nothing happened in `prod`, and the server was running all that time. An event counts from its own time, but at most from when it arrived, so a visitor whose clock is ahead hides nothing.
- On each of the last seven days, 20 events or more came in the same hours. The most recent hour is left out, because a day can begin a little later.

So it does not ask how long a site is quiet, but whether it is quiet when it never is. A shop that sleeps at night raises no alarm at night, and a site with two visits a day never raises one. The price: such a small site can break without an alert. A busy site is noticed after 2 to 3 hours, a slower one later. Sites that stop together come in one mail, and each comes once more when events arrive again. After that a site is watched again when it was steady for seven days. A summary or an alert that cannot be worked out, because the report needs too much memory or time, is in the log with the user or site; the others get theirs.

**When a mail cannot be sent** it waits in the database and is tried again after 30 seconds, then after twice that, up to an hour, and not before Nightmail allows it. It keeps its `Idempotency-Key`, so that a mail whose answer was lost is not sent twice. That includes a wrong key, a sender that is not verified and an empty balance: mend it, restart if a setting changed, and what waits is sent at its next try. An error about the mail itself, such as an address that bounced, ends it at once. A mail also ends when it is no longer useful: an error alert after 30 minutes, a link for a new password after an hour, a site outage alert after 12 hours, a summary on Wednesday, an invitation after 7 days. When Nightmail refuses a mail for good, its link stops working at once. When a mail ran out of time, an earlier try may have arrived, so its link works until its own end. **Settings, Server** shows the mails of the last 30 days with the reason. "Handed over" means that Nightmail took it, not that it arrived.

**What is stored.** Of a link only a hash. The mail with the link in it stays in the database until it was handed over or given up, then its texts are deleted. A backup made while it waits holds it too; the link in it is good for as long as said above. The key is only in the environment of the server. It is never shown, logged or returned.

**The connection** uses Blood's own TLS 1.3 with the certificates of the system. It refuses a certificate that is unknown, too old or for another name, follows no redirect, and nothing turns this off. The authors of Blood say that this code has not been audited. If that is not enough for you, leave email off.

`BLOODHOG_NIGHTMAIL_URL` is for a Nightmail that you run yourself. Plain HTTP works only to the same machine, for tests.

## Backup

The server copies its database once a day to `/data/backups` and keeps the newest two (`BLOODHOG_BACKUP_KEEP`). Each copy gets its name only after everything in it was read back. A copy is as large as the database, and it is skipped unless another 256 MiB, or half the size of the database if that is more, stay free for new events. The log then says `no copy was made` and how much is missing, so with two copies plan for a disk of about four times the database. To make one now press **Make a copy now** under **Settings, Server, Backups**, or use the command line, which also checks any copy:

```sh
docker compose exec bloodhog bloodhog backup
docker compose exec bloodhog bloodhog backup --check /data/backups/bloodhog-20260101-030000.db
```

How the server is, with the copies it has, the free disk, email and the sites that stopped sending:

```sh
docker compose exec bloodhog bloodhog status --as you@example.com
```

**These copies are on the same disk.** They help against mistakes, not against losing the machine, so take them away regularly:

```sh
docker compose cp bloodhog:/data/backups ./
docker compose cp bloodhog:/data/bloodhog.db.erased ./    # exists once a person was deleted
```

- Never copy `bloodhog.db` itself while the server runs. That copy can be broken.
- Keep `bloodhog.db.erased` with the copies. It lists, as hashes, who was deleted, so that restoring an older copy does not bring them back.
- Do not back up `bloodhog.db.salts`. It holds the secrets of the daily ids and is deleted day by day; a copy would make old days linkable. A tool that archives the whole volume takes it along, so point it at `backups` instead.
- A copy holds everything, including password hashes and data about people. Store it accordingly.

## Restore

```sh
docker compose stop
docker compose run --rm --entrypoint sh bloodhog -euc '
  mkdir before-restore
  for f in bloodhog.db bloodhog.db-wal bloodhog.db-shm; do [ ! -e $f ] || mv $f before-restore/; done
  cp backups/bloodhog-20260101-030000.db bloodhog.db'
docker compose start
```

Move all three files: an old `-wal` file beside another database would damage it. Leave `bloodhog.db.erased` where it is. Delete `before-restore` when all is well.

On a new machine, start once so that the volume exists, stop, and send the copy in from outside:

```sh
docker compose run --rm -T --entrypoint sh bloodhog -euc '
  rm -f bloodhog.db bloodhog.db-wal bloodhog.db-shm; umask 077; cat >bloodhog.db' <bloodhog-20260101-030000.db
docker compose run --rm -T --entrypoint sh bloodhog -euc 'umask 077; cat >bloodhog.db.erased' <bloodhog.db.erased
```

A site deleted after the copy was made comes back with it. Delete it again.

## Upgrade and going back

Make a backup, then:

```sh
git pull
docker compose up -d
```

The old server finishes what it has, for at most 5 seconds, and the new one starts when the data is free.

The error tracking and live flag release uses the existing database format. Backups include issue triage, error attachments, source maps, flag settings and history. An older binary can read the database from this release but will not evaluate its live flags. During rollback, leave the site configuration unchanged and restore the new binary before relying on these features.

Existing bearer tokens retain their granted scopes. Check `GET /api/v1/ops` and issue new, narrowly scoped tokens where needed. Reading the error inbox and sanitized traces needs `query:read`. Flag definitions and map listings use `config:read`. Triage needs `issues:write`, map uploads and deletion need `sourcemaps:write`, and publishing flags needs `flags:write`. The SDK and live stream use the public site key. Keep management tokens out of games.

Replay is disabled unless a site adds `data-replay` to its counter tag and the privacy mode permits it. No application integration is changed automatically by the server upgrade.

To go back, check out an earlier commit of `production` and run `docker compose up -d`. This does not work across a release that changed the database: an older program refuses a newer database and says so. Restore the copy from before the upgrade then.

If you deploy from your own repository, going back means moving its branch:

```sh
git fetch origin production
git push --force origin origin/production~1:production
```

The next push to main releases again.

## When something is wrong

| You see | It means |
|---|---|
| `no user yet: sign up with the setup token` | Normal before the [first login](#first-login) |
| `cannot use /data/bloodhog.lock: Permission denied` | A folder of the host is mounted in place of the volume and belongs to somebody else: `chown 10001:10001 FOLDER` |
| The new container starts but does not get ready | Another one still holds the data. It waits 60 seconds (`BLOODHOG_LOCK_WAIT_S`), then gives up |
| `/readyz` answers 503, `/healthz` 200 | The disk is full. Reading and deleting still work. Ingest goes on by itself once there is room |
| Many `429` answers | `BLOODHOG_PROXY_HOPS` is too low, so all visitors share the address of your CDN and with it one limit |
| `counts visitors, but their address does not arrive` in the log | The proxy does not set `X-Forwarded-For`. Views, pages and sources are right, but visitors and countries stay unknown for what arrives until it does |
| `BLOODHOG_MAIL_FROM` or `BLOODHOG_NIGHTMAIL_KEY` in the log, and the server does not start | The value cannot be used. The line says how to write it |
| No email arrives | **Settings, Server** or `bloodhog mail status` shows why. `handed over` there means: look into the spam folder, then at the list of emails in Nightmail |
| `the table of countries is damaged` in the log | The program was built from a broken file. Everything else works, but events get no country. Take another release |
| The container stops at once with exit code 132 | An image built with another `BLOOD_CPU` than `generic` on an older processor |

The image has `sqlite3` for looking into the database. Only read with it: `docker compose exec bloodhog sqlite3 -readonly /data/bloodhog.db`.

## Releases from your own repository

`.github/workflows/ci.yml` needs no secret. On each push to main that passes everything it publishes the image to `ghcr.io/OWNER/REPOSITORY` and moves `production`. In a fork it does so only after you set the repository variable `BLOODHOG_RELEASE` to `true`.

The first release stops with an error on purpose: a new package on ghcr.io is private, and servers could not pull it. Open the package on GitHub, set its visibility to public, and re-run the failed job. In a private repository this check is left out, and each server needs `docker login ghcr.io`.

GitHub starts no workflow for a push that was made with the token of a workflow. That rule is about workflows; webhooks of the repository are still sent. This is known behaviour but not spelled out in GitHub's documentation, so look at **Recent deliveries** of the webhook after your first release. If there is none for the branch `production`, press Deploy in Coolify.
