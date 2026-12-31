# Install

`stats.example.com` stands for your bloodhog server and `KEY` for the public key of your site. `bloodhog sites my-site` shows both in a line that is ready to copy. The public key permits event capture, SDK configuration and feature flag checks. It grants no access to reports or management operations. Only use a public key on a page.

- [Any page](#any-page)
- [Who is counted: four modes](#who-is-counted-four-modes)
- [Count who goes on to a page or an app](#count-who-goes-on-to-a-page-or-an-app)
- [React, Vue, Svelte, Next and other single-page apps](#react-vue-svelte-next-and-other-single-page-apps)
- [GitHub Pages and other static hosts](#github-pages-and-other-static-hosts)
- [Servers, scripts and command lines](#servers-scripts-and-command-lines)
- [Errors, stack traces and interaction replay](errors.md)
- [Live feature flags](flags.md)
- [PostHog SDKs](#posthog-sdks)
- [Content security policy and own domain](#content-security-policy-and-own-domain)
- [What it cannot see](#what-it-cannot-see)

## Any page

```sh
bloodhog sites-write create my-site --domains example.com --id-mode views
```

```html
<script referrerpolicy="no-referrer">(async u=>{try{await fetch(u,{referrerPolicy:"no-referrer"});await import(u)}catch{}})("https://stats.example.com/t.js?k=KEY")</script>
```

Put the tag anywhere in the page, best in `<head>`. It sends one `$pageview` for each view, and a new one when the address changes without a load or when the browser brings a page back from its cache.

The script has no dependencies and is about 2.5 KB packed for a site that counts views, and about 5.3 KB for others. Checking a flag loads a separate module of about 2.6 KB gzipped on first use. If the server is down, slow or blocked, the page does not notice. That is why the tag is not a plain `<script src>`: a browser would hold back the page's `load` event until the server answers, also with `async`, and everything that waits for `load` with it. A plain one would also send your server the cookies of your whole domain, and the full address of the page if your site has an open referrer policy. For a policy without inline scripts there is [another tag](#content-security-policy-and-own-domain).

Pages on `localhost` and `*.local` count for the environment `dev`, also with this key, so look for your first test with `--env dev`.

### Options

Attributes of the tag, such as `<script data-time referrerpolicy="no-referrer">(async u=>...`:

| Attribute | Effect |
|---|---|
| `data-time` | Also measures how long a page is in use. Only needed in `views` mode, the others always do. See below |
| `data-manual` | Sends no view by itself. Call `bloodhog.page()` |
| `data-hash` | What follows `#` is a page of its own, for routers such as `/#/cart` |
| `data-release="1.4.0"` | Names the build on every event. Use the same value for [source maps](errors.md#read-original-javascript-locations) |
| `data-replay` | Enables [short interaction replays](errors.md#opt-in-to-interaction-replay) on errors when the privacy settings permit it |

Time in use means: the page is visible and somebody moved, typed, scrolled or tapped in the last 60 seconds.

The page of a site shows it as "Time per visit", or as "Time per view" in `views` mode once a page has sent some. For each page or source it is the column `engaged_s`, in seconds. A view without the attribute counts as 0, so ask for the pages that have it:

```sh
bloodhog query web --sites my-site --by page
```

### Events of your own

In HTML, on anything that can be clicked or on a form. Other `data-bh-` attributes become properties:

```html
<button data-bh-event="plan_chosen" data-bh-plan="pro">Take Pro</button>
```

In JavaScript:

```js
bloodhog.capture('plan_chosen', { plan: 'pro' })
```

The script may arrive after your code runs. To be safe at any time, start with this line; what is pushed before is kept:

```js
window.bloodhog = window.bloodhog || []
bloodhog.push(['capture', 'plan_chosen', { plan: 'pro' }])
```

| Call | Effect |
|---|---|
| `capture(name, props)` | Sends an event |
| `page()` | Begins a new view |
| `identify(id, props)` | After a login: this browser is this user. What it did before joins |
| `reset()` | After a logout: the next person is somebody else |
| `group(type, id)` | Names the company or team of all later events |
| `consent(true)` or `consent(false)` | What the visitor said, see below |
| `error(error, props)` | Reports an error that your code caught. Uncaught ones are reported by themselves |

In `views` mode only `capture` and `page` do something. The other calls above do nothing.

### Errors and live flags

Open **Errors** to see grouped exceptions, the affected releases and the stack trace for each occurrence. [Error tracking](errors.md) explains release maps, caught errors, server events and what the optional replay stores.

The full counter adds `flag(key, properties)` and `flagPayload(key, properties)` for one-time checks. Both return promises. Call `watchFlag` to receive changes automatically in a running app. Use the queue until the counter has loaded.

```js
window.bloodhog = window.bloodhog || []
bloodhog.push(['watchFlag', 'ranked-matches', value => {
  document.querySelector('#ranked').hidden = value !== true
}])
```

A targeting rule uses properties you supply with the check. See [Feature flags](flags.md) for consent, testing, unsubscribe, rollout, rollback and server examples, including the [Blood client](flag-client.md). These methods are absent from the `views` counter.

## Who is counted: four modes

`bloodhog sites-write update my-site --id-mode MODE` sets it. The page learns the mode with the script, before anything is stored, and a change reaches every page within ten minutes. There is nothing to set in the page.

| Mode | Stored in the browser | Answers |
|---|---|---|
| `views` | nothing | Views and their sources. No visitors, no visits |
| `cookieless` | nothing | Visitors of one day. The server makes an id from address and browser that nobody can repeat after that day |
| `consent` (default) | nothing until `consent(true)` | As `cookieless`, and after a yes as `persistent` |
| `persistent` | one random id in `localStorage` | Visitors over time |

In every mode the server works out the visitor's **country** from the address of the request, stores the two letters and forgets the address. It asks no other service, and the script has no part in it. In `views` mode that is one thing more that is known about a view, beside the names of browser, system and kind of device. It does not join two views, but on a site with few visitors a rare country can point to somebody. `BLOODHOG_COUNTRY=off` on the server turns it off for all sites; there is no switch for one site. Consent and Global Privacy Control do not change it.

No mode writes a cookie. In `views` mode the script sent to the page has no code for storage or ids, and the server drops every id that something else sends.

Call `consent` from your banner:

```js
bloodhog.push(['consent', true])
```

A no takes the id away again and discards unsent events. In `persistent` mode the refusal itself survives a logout and a reload, so the next page respects it. A browser with Global Privacy Control or Do Not Track stores nothing until the visitor says yes to you.

The Bloodhog counter ignores `identify` and `group` while identity storage is off, including on a `cookieless` site. In `consent` mode call them **after** `consent(true)`. If the visitor withdraws and later grants consent again, call them again. Previous calls are discarded. Never put personal data into custom event properties or error messages.

In `consent` mode a grant lets open tabs detect a withdrawal. If browser storage cannot hold the full account record, the counter tries to keep just the grant. If that also fails or the record becomes unreadable, the counter stays anonymous and skips replay and targeting until it can verify consent.

If a site goes from `persistent` or `consent` to `views`, ids that browsers kept from before stay there unused. Run `bloodhog.reset()` or clear `localStorage` keys that begin with `bh_` if you want them gone.

## Count who goes on to a page or an app

Give the goal `convert` a place instead of the name of an event. It is counted where the link is, with the source of that view, so the place itself needs no tag:

```sh
bloodhog sites-write update my-site --goals 'convert=/play|store.example/app/42'
bloodhog query trend --sites my-site --events @convert --measure events --by referrer
```

| Goal | Matches links to |
|---|---|
| `/play` | that page of your own site |
| `/docs/*` | every page below it |
| `store.example/app/42` | a page of another site, with or without `www.` |
| `store.example/app?id=42` | the same, when the link has that parameter. It may have others |

`sites-write test_goals my-site --goals ...` saves nothing and says what goals about events would have counted in the last 28 days, with similar names when an event of that name never came. Clicks on links are counted only from the moment such a goal is saved.
| `steam://run/7` | an app |

Clicks, taps, the middle button, the keyboard and new tabs all count. A place counts once for each view, however often somebody clicks. Links to the page somebody is on do not count.

A link that is not an `<a href>`, such as a button that calls `location.assign`, needs the name of the place:

```html
<button data-bh-event="/play">Play</button>
```

## React, Vue, Svelte, Next and other single-page apps

Use the same tag. There is no package to install, and the router needs no code: a change of the path is a new view. A change of only the query, such as a filter, is not.

| Framework | Where the tag goes |
|---|---|
| React, Vue or Svelte with Vite | `index.html` |
| SvelteKit | `src/app.html` |
| Next | in `app/layout.js` |

```jsx
import Script from 'next/script'

export default function Layout({ children }) {
  return <html><body>{children}<Script id="stats" referrerPolicy="no-referrer">
    {'(async u=>{try{await fetch(u,{referrerPolicy:"no-referrer"});await import(u)}catch{}})("https://stats.example.com/t.js?k=KEY")'}
  </Script></body></html>
}
```

Frameworks catch errors themselves, so hand them on:

```js
const report = error => (window.bloodhog = window.bloodhog || []).push(['error', error])

// React 19
createRoot(element, { onCaughtError: report, onUncaughtError: report })
// Vue
app.config.errorHandler = error => { console.error(error); report(error) }
```

A tag manager may add the script later. That works too. So does `import('https://stats.example.com/t.js?k=KEY')` in code of your own; options need a tag. Your page's own referrer policy decides then what the request for the script says about the page.

## GitHub Pages and other static hosts

Put the tag in the HTML, or in the layout or head template of your generator. Many projects share `NAME.github.io`, so name the path of the project:

```sh
bloodhog sites-write create my-project --domains my-name.github.io/my-project --id-mode views --goals 'convert=/my-project/play'
```

Places in goals begin at the host, so the project's path is part of them. Projects on the same host also share `localStorage`; each keeps its own id under its own key.

## Servers, scripts and command lines

For a Blood service, use [errorclient](error-client.md) to report failures with explicit stack frames, and [flagclient](flag-client.md) to watch live flags. Use separate credentials. The server ingest key starts with `bhs_` and the evaluation key starts with `bhp_`.

Send to `/v1/events` with the **secret** key, which `bloodhog sites-write rotate_key my-site --key secret` makes; it first says what will happen and gives a `--confirm` to repeat it with. An old key goes on working until `sites-write block_key my-site --old-key KEY` ends it. An event sent with it is trusted, which matters for payments. Keep it out of pages and apps.

```sh
curl -sS "$BLOODHOG_URL/v1/events" -H "Authorization: Bearer $BLOODHOG_KEY" -H 'Content-Type: application/json' \
  -d "{\"event\":\"deploy_finished\",\"uuid\":\"$(uuidgen)\",\"distinct_id\":\"ci\",\"source\":\"server\"}"
```

```python
import datetime, json, os, urllib.request, uuid

def capture(event, user=None, **props):
    body = {"event": event, "uuid": str(uuid.uuid4()), "distinct_id": user, "source": "server", "properties": props,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()}
    request = urllib.request.Request(os.environ["BLOODHOG_URL"] + "/v1/events", json.dumps(body).encode(),
        {"Authorization": "Bearer " + os.environ["BLOODHOG_KEY"], "Content-Type": "application/json"})
    urllib.request.urlopen(request, timeout=3).read()

capture("purchase", "user-42", value=19.99, currency="EUR", transaction_id="order-7")
```

```js
await fetch(process.env.BLOODHOG_URL + '/v1/events', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + process.env.BLOODHOG_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ event: 'report_made', uuid: crypto.randomUUID(), distinct_id: 'user-42', source: 'server', properties: { pages: 3 } }),
})
```

Several events go in one request as `{"batch":[...]}`, up to 1,000. Give each a `uuid`: when you repeat a request after an error, what arrived the first time is not counted again. `200` means stored. After `429` and `503` wait as long as `Retry-After` says.

**Countries.** An event sent with the secret key never gets the country of the machine that sent it, whatever its `source` is, because that is your backend and not your user. If you want the country, put the address your user came from into the property `$ip`, such as `"$ip": "2001:db8::1"`. It is looked up and not stored. Or name the country yourself as `$geoip_country_code`, such as `DE`, which wins. With the public key it depends on who sends the event. One whose `source` is `web`, `ios`, `android`, `desktop` or `cli` counts as sent by the user's own machine and gets the country of its address, and so does one of a library that runs there, such as posthog-js, posthog-ios or posthog-react-native. One whose `source` is `server` or `import` works as with the secret key, and so does one without a `source`, unless a browser or an app sends it. So a backend that passes on what browsers did should use the secret key.

From a shell, `bloodhog capture deploy_finished --user ci --prop version=1.4.0` does the same.

## PostHog SDKs

Change the host and the key, nothing else:

```js
posthog.init('KEY', { api_host: 'https://stats.example.com' })
```

```js
import { PostHog } from 'posthog-node'

const posthog = new PostHog(process.env.BLOODHOG_KEY, { host: process.env.BLOODHOG_URL })
posthog.capture({ distinctId: 'user-42', event: 'invited' })
await posthog.shutdown()
```

The tests run posthog-node 4 and 6 and what posthog-js 1.467 sends. The other SDKs speak the same protocols but are not tested here. Use a domain of its own as the host and not a path such as `example.com/stats`, because some SDKs drop the path.

- posthog-node and other SDKs for servers ask for no country unless told to, as with PostHog. Make the client with `disableGeoip: false` and put your user's address into the property `$ip`.
- [Feature flags](flags.md#http-posthog-and-mcp) support PostHog decision requests. Use a Bloodhog watcher or subscribe to revisions and refresh your SDK for live changes.
- The [live refresh hook](flags.md#use-an-existing-posthog-js-integration) adds push updates to an existing posthog-js installation.
- [Error tracking](errors.md) understands PostHog exception lists. The optional interaction replay uses the Bloodhog counter. Full session recordings are discarded and surveys are unavailable.
- posthog-js stores its own ids in cookies and `localStorage` whatever the mode of the site is. In `views` mode the server drops them, but the browser has them. Use the script above, or set `persistence: 'memory'`.
- posthog-js describes the browser on every event: time zone, language, sizes, exact versions, the title of the page. In `views` mode the server keeps none of that, only the names of browser, system and kind of device.
- posthog-js names the source of a visit's first page on every page. In `views` mode only the first page keeps it, and links to a goal are not counted.

## Content security policy and own domain

```
script-src 'nonce-VALUE' https://stats.example.com; connect-src https://stats.example.com
```

The tag is an inline script, so it needs the page's nonce: `<script nonce="VALUE">`. A policy without a nonce and without `'unsafe-inline'` takes this one instead, with only the address in `script-src`:

```html
<script async crossorigin="anonymous" referrerpolicy="no-referrer" src="https://stats.example.com/t.js?k=KEY"></script>
```

It counts the same. The one difference: while the server accepts connections but does not answer, the page's `load` event waits for it.

The counter uses no `eval` and adds no style or frame. If you use flags, allow `/flags.js` from the same host in `script-src` and the `/flags/` paths in `connect-src`. If a policy forbids it, it stops after the first try. It changes with the mode and goals of your site, so an `integrity` hash would break it.

Ad blockers may block any analytics server. A domain below your own, such as `stats.example.com` for `example.com`, is blocked less often than a foreign one. If you pass a path on instead, such as `/s/*`, change the address in the tag and nothing else: events go next to where the script came from. That proxy has to hand on `X-Forwarded-For`, and `BLOODHOG_PROXY_HOPS` has to count it.

## What it cannot see

- People who block it, and people without JavaScript.
- A link opened with "Open in new tab" from the right-click menu. No browser tells the page.
- People who reach the place of a goal any other way than by a link on a page with the tag.
- In `views` and `cookieless` mode, what happens while the server is away, once the visitor leaves the page: waiting events are only in memory. With an id they wait in `localStorage` for up to 7 days.
- One person on `example.com` and `app.example.com` as one before a login, because each has its own `localStorage`. After `identify` they are one.
- Visitors over more than 7 days in Safari, when they do not come back in between: it deletes what scripts stored.
- Browsers that cannot finish a request after the page is gone, such as Firefox before 133, may lose the last events of a page.
