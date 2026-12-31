# Live flags in a Blood server

[flagclient](../pkg/flagclient) needs a public site key for the intended environment. It sends only the requested flag names and your evaluation context to Bloodhog. It has no dependency on the analytics app, database or CLI. Keep authorization checks on your server.

## Install

Copy `pkg/flagclient` into a Blood 0.0.28 workspace. Include it in the workspace members and add these grants to `workspace.blood` if missing.

```blood
grants: [
    Grant { source: .Blood, via: ["http", "tls.io"], caps: [.Fs, .Net] }
    Grant { source: .Blood, via: ["http", "schedule"], caps: [.Clock] }
]
```

This `app/package.blood` runs the example below. Run `blood pkg lock` in the workspace.

```blood
Package {
    name: "demo"
    entry: "demo.main"
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    deps: [
        Dep { name: "flagclient", caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
    ]
}
```

## Watch a running game server

Save this as `app/main.blood`, set `BLOODHOG_URL` and `BLOODHOG_KEY` (the `bhp_` key), then run `blood run app`. Enable or edit `ranked-matches` in **Flags**. The first callback supplies the current state.

```blood
namespace demo

pub fn main() fails { flagclient.Error } {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let origin = std.sys.Env.var("BLOODHOG_URL") ?? "http://127.0.0.1:8080"
        let flags = flagclient.Client.new(origin, std.sys.Env.var("BLOODHOG_KEY") ?? "")?
        let local = origin.starts_with("http://")
        let config = http.ClientReactorConfig { allow_http: local, allow_private_ips: local }
        provide { http.DnsLookup, tls.Unaudited, http.Client.Reactor(config) } {
            let server = flagclient.Context { distinct_id: "eu-01", person_properties: "{\"region\":\"eu\"}" }
            flags.watch("ranked-matches", server) { result =>
                if result.enabled() {
                    std.sys.Stdio.eprintln("Ranked matches enabled")
                } else {
                    std.sys.Stdio.eprintln("Ranked matches disabled")
                }
                true
            }?
        }
    }
}
```

Use `flags.get("ranked-matches", server)?` for a one-time check. The batch methods `get_many` and `watch_many` accept up to 250 distinct flag keys. Both deliver decisions in key order. Each decision has `key`, `value` (`.On`, `.Off`, `.Variant(name)`, `.Missing` or `.Unavailable`) and `payload`, an optional JSON string. Only on and variant decisions are enabled.

Supply `person_properties`, `groups` and `group_properties` as JSON objects encoded as text. Set `consent: false` to omit all IDs, groups and properties from the request.

## Running alongside request handlers

- Use one `watch_many` per stable context. Run it in a scoped `fork`, update a shared atomic or mutex in the callback and read that state in handlers. Leave at least two connections per watched origin for the stream and the checks. Return `false` to stop or call `cancel()` on the task. Use a one-time batch for individual players.
- A stream sends revision changes. The client fetches the batch again on a new revision and calls you only when a decision or payload changes. If the stream fails, it checks the revision every five seconds and retries the stream after 30 seconds.
- Deletion yields `.Missing`. A failed evaluation or lost connection to both endpoints clears prior decisions with `.Unavailable`. Temporary failures retry after 1, 2, 4, 8, 16 and then 30 seconds. A revoked key stops the watcher with `.Denied`. Lookups never add an exposure event.
- An HTTP `429` or `503` with numeric `Retry-After` returns `.RetryAfter(seconds)` from a one-time evaluation, bounded to 60 seconds. Watchers respect this delay when retrying a batch. A full stream pool can still serve polling requests.
- Requests are single-hop. Plain HTTP is restricted to loopback. [Blood's HTTP documentation](https://github.com/anomalyco/blood/blob/v0.0.28/pkg/http/README.md) describes its TLS implementation as unaudited and advises against production use. For production, use a trusted reverse proxy on loopback to handle upstream TLS.

## Serve local decisions to requests

Use `client.with_live` for one stable server context. The callback receives a read-only `flagclient.Reader` shared by request handlers or scoped workers. One background task watches the whole batch. Each refresh swaps in the new decisions together. No network operation runs under the cache lock.

- `flags.enabled(key)` reads a boolean without copying a payload. `flags.get(key)` returns a local copy of the decision and its optional JSON payload. Neither method calls Bloodhog.
- Before the first answer, after a failed check and during cancellation, the fallback is `.Unavailable` and `enabled` is false. A deleted flag in the batch yields `.Missing`. A name outside the batch yields `.Unavailable`.
- Every `with_live` call owns a fresh cache. Only its watcher writes to it. The reader holds no project key or evaluation context. Returning from the callback cancels and joins the watcher. A terminal failure such as key revocation clears the cache and sets `flags.error()`. The example exits on that signal. A game can keep serving with the fallback instead.

Replace `app/main.blood` above with this service. It listens on loopback. Set `ranked-matches` to a boolean rollout and `physics` to a variant rollout in the same environment, then run `blood run app`. Try `curl http://127.0.0.1:8091/ranked` and `curl http://127.0.0.1:8091/physics`. Change a flag and repeat the request. Stop the service with Ctrl-C.

```blood
namespace demo

layer App.Matches(flags: view flagclient.Reader): http.App {
    fn routes(mut b: http.RouterBuilder) fails { http.RouteConflict } {
        b.add(.Get, "/ranked", 1)?
        b.add(.Get, "/physics", 2)?
    }

    fn handle(mut req: http.Request) -> http.Response {
        if http.unmatched_response(req) is .Some(answer) { return answer }
        if req.route_id == 1 {
            return http.Response.text(200, "ranked = ${flags.enabled("ranked-matches")}\n")
        }
        let mode = match flags.get("physics").value {
            .Variant(name) => name.clone(),
            .On => "on",
            .Off => "off",
            .Missing => "missing",
            .Unavailable => "unavailable",
        }
        http.Response.text(200, "physics = $mode\n")
    }
}

pub fn main() -> u8 fails { flagclient.Error } {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let origin = std.sys.Env.var("BLOODHOG_URL") ?? "http://127.0.0.1:8080"
        let client = flagclient.Client.new(origin, std.sys.Env.var("BLOODHOG_KEY") ?? "")?
        let local = origin.starts_with("http://")
        let config = http.ClientReactorConfig { allow_http: local, allow_private_ips: local }
        provide { http.DnsLookup, tls.Unaudited, http.Client.Reactor(config) } {
            let server = flagclient.Context { distinct_id: "eu-01" }
            client.with_live(["ranked-matches", "physics"], server) { flags =>
                provide { App.Matches(flags) } {
                    try {
                        let listener = http.listen(8091)?
                        defer { std.sys.Net.close(move listener) ?? () }
                        let signals = std.sys.Signals.open([.Int, .Term])?
                        defer signals.close() ?? ()
                        http.serve_on_signals(listener, signals, http.ServeOptions { tick_ms: .Some(500) }) { _ =>
                            if flags.error().is_some() { .Stop } else { .Continue }
                        }?
                        0u8
                    } catch { _ => {
                        std.sys.Stdio.eprintln("Cannot serve the local flag demo on port 8091")
                        1u8
                    } }
                }
            } catch { why => {
                std.sys.Stdio.eprintln("Flag watch stopped ($why)")
                1u8
            } }
        }
    }
}
```
