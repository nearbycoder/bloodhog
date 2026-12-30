<img src="app/assets/icon.svg" width="96" height="96" alt="A red hog whose head is a drop of blood">

# bloodhog

Product analytics that you run yourself, for any web app or application: a SaaS, a shop, a blog, a game, a phone app, a backend or a command line. One container holds many sites. People and AI agents ask it the same questions and get the same answers.

- **One line for a website.** The script is 2.5 to 3.7 KB and needs no configuration. PostHog's SDKs work too: change their host, keep your code.
- **Web pages** for all sites and each one, a report builder, settings and tokens. They work without JavaScript.
- **Reports** over one site or all: trends, breakdowns, funnels, retention, visits and their sources, revenue, errors, lifecycle, and people who use several of your sites.
- **Made for agents.** An MCP server, a REST API and a command line run the same operations, and answer in short tables.
- **Honest numbers.** An answer says what was left out, capped or still incomplete. Unique visitors are never added up.
- **Private by default.** No full IP address or user agent is stored, and visitors get a daily id until they consent. Countries come from a table inside the program, so no other service learns who visits you. Set to `views`, a site follows nobody at all.
- **One process, one SQLite file.** It answers an SDK only after the event is on disk.

It is written in [Blood](https://github.com/anomalyco/blood). [docs/DESIGN.md](docs/DESIGN.md) says how it works and why.

bloodhog is an independent project. It is not affiliated with or endorsed by PostHog.

## Status

Early. It passes its tests, which send events with real SDKs and compare every answer with a count of their own, and kill the server while it writes. It has not run for long on a real server yet. Expect changes, and keep backups.

What is missing or limited:

| | |
|---|---|
| Feature flags | None. SDKs that ask get no flags |
| Session replay, surveys, heatmaps | None. Replay data is accepted and thrown away |
| SQL | None |
| Countries | From a table inside the program, which is wrong for a few addresses in a hundred and as old as your release. A header of your CDN wins if you name one. No regions, no cities |
| Tested SDKs | posthog-js and posthog-node. Others speak the same protocol but were not tried |
| Tested browsers | The script in Chrome and WebKit, the web pages in Chrome |
| MCP sign-in | A token. No OAuth, so clients that insist on it cannot connect |
| Size | One server, one copy. Measured on a laptop: 5 million events take about 105 MB, and a report over them well under a second. We expect it to stay comfortable to about 25 million events on a small server, but have not measured that |

## Quick start

You need Docker with Compose. The branch `production` names the newest tested image:

```sh
git clone --branch production --single-branch https://github.com/nearbycoder/bloodhog.git
cd bloodhog
docker compose up -d
docker compose logs bloodhog | grep 'setup token'
```

Open <http://127.0.0.1:8080> in Chrome and enter the setup token. The pages lead you through the first user and the first site, show the line to put into it, and say when the first event is there.

The command line does the same:

```sh
docker compose exec bloodhog bloodhog login http://127.0.0.1:8080 --setup --email you@example.com
docker compose exec bloodhog bloodhog sites-write create my-app --preset saas --domains example.com
```

`--preset` takes `saas`, `content`, `commerce`, `game`, `mobile`, `desktop`, `backend` or `cli`: it sets which events count as a sign-up, a conversion or a purchase, and you can change that.

To receive events from the internet, put a proxy with TLS in front: [docs/self-hosting.md](docs/self-hosting.md) has examples, the steps for Coolify, backups and upgrades.

## Send events

From a website:

```html
<script referrerpolicy="no-referrer">(async u=>{try{await fetch(u,{referrerPolicy:"no-referrer"});await import(u)}catch{}})("https://stats.example.com/t.js?k=THE-PUBLIC-KEY")</script>
```

It counts views, also in single-page apps, and links that people follow to your app or a shop. A site chooses whether it only counts views, tells visitors apart for one day, asks for consent, or remembers visitors. [docs/install.md](docs/install.md) has the four modes, frameworks, events of your own, servers and [posthog-js](https://github.com/PostHog/posthog-js).

From anywhere else, with a PostHog SDK or plain HTTP:

```sh
curl https://stats.example.com/v1/events \
  -H 'Authorization: Bearer THE-PUBLIC-KEY' -H 'Content-Type: application/json' \
  -d '{"batch":[{"event":"sign_up","distinct_id":"user-1","properties":{"plan":"pro"}}]}'
```

`{"status":1,"results":{}}` means it is stored.

## Connect an agent

Make a token under **Settings** in the web pages, which then show the finished command for Claude Code, or on the command line. Without other options it can read reports and settings and add notes, and it cannot see single people:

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

## Email

Optional. Without it everything else works, and you pass passwords on yourself. With it bloodhog sends:

| | Who gets it |
|---|---|
| An invitation with a link to choose a password | Whoever an owner adds under **Settings, People** without a password |
| A link for a new password, and a notice after each change | Whoever asks on the sign-in page |
| A summary of the week, on Monday morning | Whoever turns it on under **Settings, Your account** |
| An alert when a site stops sending events, and when it is back | Whoever turns it on there |

Mails go through [Nightmail](https://nightmail.dev), an email API. **It is an outside service: it sees the addresses and the texts of these mails.** That includes the links, and the names of your sites with their weekly totals and sources. Nothing else about your visitors is sent.

1. Create an account at <https://nightmail.dev>.
2. Under **Domains**, add your domain and publish the DNS records it shows. Wait until it says that the domain is verified. Nightmail lets go of a domain whose records are not there after 72 hours; add it again then.
3. Under **API keys**, create a key with the permission **Send**, limited to that domain. You see it once.
4. Set these for the server, in `.env` or in Coolify, and restart it. `BLOODHOG_URL` must be set too, because the links in the mails use it:

   ```sh
   BLOODHOG_URL=https://stats.example.com
   BLOODHOG_NIGHTMAIL_KEY=THE-KEY
   BLOODHOG_MAIL_FROM=bloodhog <hello@example.com>
   ```

5. Send a test under **Settings, Email**, or on the command line. It shows what Nightmail answered, and what to do about it:

   ```sh
   docker compose exec bloodhog bloodhog mail test you@example.com --as you@example.com
   ```

[docs/self-hosting.md](docs/self-hosting.md#email) has the details: when an alert comes, what happens when a mail cannot be sent, and what is stored.

## Develop

You need the Blood release named in `workspace.blood`, Clang, LLD, Node 22.13 or newer, and Google Chrome.

```sh
scripts/check.sh                        # types, lint and tests
scripts/e2e.sh                          # the built program, driven by real SDKs, MCP clients and a browser
scripts/ui.sh                           # its web pages in Chrome
scripts/build.sh out                    # what a release holds
node scripts/build-geo.mjs              # fetches the newest table of countries, which then belongs into a commit
deploy/smoke.sh program out/bloodhog    # start, first login, hand-over, kill, backup, restore
```

Please report security problems as [SECURITY.md](SECURITY.md) says. Licence: [MIT](LICENSE). The table of countries is in the public domain, see [docs/self-hosting.md](docs/self-hosting.md#countries).
