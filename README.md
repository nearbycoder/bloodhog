# bloodhog

Product analytics that you run yourself, for any web app or application: a SaaS, a shop, a blog, a game, a phone app, a backend or a command line. One container holds many sites. People and AI agents ask it the same questions and get the same answers.

- **Works with PostHog's SDKs.** Change their host, keep your code.
- **Reports** over one site or all: trends, breakdowns, funnels, retention, visits and their sources, revenue, errors, lifecycle, and people who use several of your sites.
- **Made for agents.** An MCP server, a REST API and a command line run the same operations, and answer in short tables.
- **Honest numbers.** An answer says what was left out, capped or still incomplete. Unique visitors are never added up.
- **Private by default.** No full IP address or user agent is stored, and visitors get a daily id until they consent. Set to `views`, a site follows nobody at all.
- **One process, one SQLite file.** It answers an SDK only after the event is on disk.

It is written in [Blood](https://github.com/anomalyco/blood). [docs/DESIGN.md](docs/DESIGN.md) says how it works and why.

bloodhog is an independent project. It is not affiliated with or endorsed by PostHog.

## Status

Early. It passes its tests, which send events with real SDKs and compare every answer with a count of their own, and kill the server while it writes. It has not run for long on a real server yet. Expect changes, and keep backups.

What is missing or limited:

| | |
|---|---|
| Web pages | Not in this version. Use an agent, the command line or the API |
| Our own browser script | Not in this version. Use posthog-js |
| Feature flags | None. SDKs that ask get no flags |
| Session replay, surveys, heatmaps | None. Replay data is accepted and thrown away |
| SQL | None |
| Countries | Only from a header of your proxy or CDN |
| Tested SDKs | posthog-js and posthog-node. Others speak the same protocol but were not tried |
| MCP sign-in | A token. No OAuth, so clients that insist on it cannot connect |
| Size | One server, one copy. Measured on a laptop: 5 million events take about 105 MB, and a report over them well under a second. We expect it to stay comfortable to about 25 million events on a small server, but have not measured that |

## Quick start

You need Docker with Compose. The branch `production` names the newest tested image:

```sh
git clone --branch production --single-branch REPOSITORY-URL bloodhog
cd bloodhog
docker compose up -d
docker compose logs bloodhog | grep 'setup token'
docker compose exec bloodhog bloodhog login http://127.0.0.1:8080 --setup --email you@example.com
docker compose exec bloodhog bloodhog sites-write create my-app --preset saas --domains example.com
```

The last command prints the public key of the site. `--preset` takes `saas`, `content`, `commerce`, `game`, `mobile`, `desktop`, `backend` or `cli`: it sets which events count as a sign-up, a conversion or a purchase, and you can change that.

To receive events from the internet, put a proxy with TLS in front: [docs/self-hosting.md](docs/self-hosting.md) has examples, the steps for Coolify, backups and upgrades.

## Send events

From a browser, with [posthog-js](https://github.com/PostHog/posthog-js):

```js
posthog.init('THE-PUBLIC-KEY', { api_host: 'https://stats.example.com' })
```

From anywhere else, with another PostHog SDK or plain HTTP:

```sh
curl https://stats.example.com/v1/events \
  -H 'Authorization: Bearer THE-PUBLIC-KEY' -H 'Content-Type: application/json' \
  -d '{"batch":[{"event":"sign_up","distinct_id":"user-1","properties":{"plan":"pro"}}]}'
```

`{"status":1,"results":{}}` means it is stored.

## Connect an agent

Make a token. Without other options it can read reports and settings and add notes, and it cannot see single people:

```sh
docker compose exec bloodhog bloodhog tokens create my-agent --as you@example.com
```

Point any MCP client that can send a header to `https://stats.example.com/mcp`. For Claude Code:

```sh
claude mcp add --transport http bloodhog https://stats.example.com/mcp --header "Authorization: Bearer THE-TOKEN"
```

Most other clients take this:

```json
{
  "mcpServers": {
    "bloodhog": {
      "type": "http",
      "url": "https://stats.example.com/mcp",
      "headers": { "Authorization": "Bearer THE-TOKEN" }
    }
  }
}
```

Then ask: *Which of my sites grew this week, and where did the visitors come from?*

`bloodhog mcp` serves clients that only speak over stdin. `bloodhog query --help` shows the same reports on the command line, and `GET /api/v1/ops` lists the operations of the REST API with their arguments.

Event names, addresses and error messages were written by strangers. Give an agent that can also act elsewhere a token that only reads.

## Develop

You need the Blood release named in `workspace.blood`, Clang, LLD and Node 22.

```sh
scripts/check.sh                        # types, lint and tests
scripts/e2e.sh                          # the built program, driven by real SDKs and MCP clients
scripts/build.sh out                    # what a release holds
deploy/smoke.sh program out/bloodhog    # start, first login, hand-over, kill, backup, restore
```

Please report security problems as [SECURITY.md](SECURITY.md) says. Licence: [MIT](LICENSE).
