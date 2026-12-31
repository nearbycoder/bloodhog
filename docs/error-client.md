# Report errors from a Blood server

[errorclient](../pkg/errorclient) sends one caught failure to Bloodhog using the host’s first-party `http.Client`. Use a server ingest key (`bhs_`) for the target site and environment. Keep it out of browser code, game binaries distributed to players, command arguments and logs.

Blood 0.0.28 has no public stack walker for caught failures. Supply source locations from your code, or pass an existing sanitized stack as `stack`. The client does not intercept traps, inspect memory or record UI interactions.

## Set up a standalone example

Copy `pkg/errorclient` to `errorclient` beside an `app` directory. Use this `workspace.blood`, or merge the members and grants into your existing workspace.

```blood
Workspace {
    toolchain: "0.0.28"
    members: ["errorclient", "app"]
    grants: [
        Grant { source: .Blood, via: ["http", "tls.io"], caps: [.Fs, .Net] }
        Grant { source: .Blood, via: ["http", "schedule"], caps: [.Clock] }
    ]
}
```

Save this as `app/package.blood`.

```blood
Package {
    name: "demo"
    entry: "demo.main"
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    deps: [
        Dep { name: "errorclient", caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
    ]
}
```

## Send a caught failure

Save this as `app/main.blood`. The example deliberately rejects an older save. Pass frames in call order, starting with the oldest caller. **Errors** displays the failure first. The flag outcome here represents a decision observed by the game. Omit `flags` if you have no relevant decision.

```blood
namespace demo

priv enum SaveError { UnsupportedVersion }

priv fn read_save(version: u32) fails { SaveError } {
    if version != 3 { fail SaveError.UnsupportedVersion }
}

priv fn resume(version: u32) fails { SaveError } {
    read_save(version)?
}

pub fn main() fails { errorclient.Error } {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let origin = std.sys.Env.var("BLOODHOG_URL") ?? "http://127.0.0.1:8080"
        let client = errorclient.Client.new(origin, std.sys.Env.var("BLOODHOG_KEY") ?? "")?
        let local = origin.starts_with("http://")
        let config = http.ClientReactorConfig { allow_http: local, allow_private_ips: local }
        provide { http.DnsLookup, tls.Unaudited, http.Client.Reactor(config) } {
            resume(2) catch { _ => {
                let report = errorclient.Report.new("SaveError", "The save uses an older format",
                    release: "1.4.0", fingerprint: "load-save",
                    frames: [
                        errorclient.Frame { function: "resume", file: "app/main.blood", line: 10, column: 5 },
                        errorclient.Frame { function: "read_save", file: "app/main.blood", line: 6, column: 23 },
                    ],
                    flags: [("save-format", .Variant("compact"))],
                )?
                client.send(report)?
            } }
        }
    }
}
```

Set `BLOODHOG_URL` to the origin of your instance and supply `BLOODHOG_KEY` from your secret store. Run `blood pkg lock` and `blood run app`. Look for `load-save` under **Errors**. For a site named `arcade`, use `bloodhog trace arcade load-save --full`. Expect `read_save` above `resume`, release `1.4.0` and source `server`.

The example uses Blood's development TLS provider. [Blood’s HTTP guide](https://github.com/anomalyco/blood/blob/v0.0.28/pkg/http/README.md) warns against production use of this unaudited TLS implementation. For production, point the client at a trusted loopback proxy that handles upstream TLS. Plain HTTP is limited to `localhost`, `127.0.0.1` and `[::1]`. Use a single-hop HTTP provider without redirects, retries or request logging.

## Keep reporting off the game loop

`send` waits for its own request to complete. Start one worker around the lifetime of your game server. Handlers call `try_send` and can count a full or closed queue as a lost diagnostic. This example drops excess reports and failed sends. Close the queue at shutdown before joining the worker.

```blood
let queue = std.sync.Channel.new<errorclient.Report>(16)
defer std.sync.Channel.release(move queue)
scope {
    let worker = fork {
        while (try queue.recv()) is .Ok(next) {
            let _ = try client.send(next)
        }
    }
    let _ = queue.try_send(move report)
    queue.close()
    worker.join_ok()
}
```

The example uses one queued item. In a running server, put the game loop between the worker setup and `queue.close()`. Keep the worker inside the same `provide` scope as the HTTP client. Rate-limit repeated errors before building reports.

## Delivery and privacy

- A report has an immutable UUIDv7 and event time. To retry after a timeout or temporary outage, send the **same report**. `report.uuid()` returns its ID. Construct a new report for each new failure. The client issues one POST per call, with a 2.5-second total timeout, a 64 KiB request cap and a 4 KiB reply cap.
- `errorclient.Error` distinguishes invalid input, denial, timeouts, cancellation, unavailable transport, refused HTTP status, invalid replies and dropped events. A server drop is a failure even if the HTTP status is 200. Do not log request data or raw transport errors.
- Supply a one-line error type and message (up to 200 and 1,000 bytes). Use project-relative filenames. Set `handled: false` only for an unhandled failure. Omit `fingerprint` for automatic grouping. Release and fingerprint each allow 100 bytes.
- Include up to three causes, outermost first, using `causes: [errorclient.Cause { kind: "FormatError", message: "Unsupported header" }]`. Each error accepts up to 30 frames or 32 KiB of stack text. For text, use recognized locations such as `at decode (state.blood:37:9)`, nearest failure first.
- Only pass reviewed diagnostic strings. Never include tokens, player details, request bodies, private paths or local variables. There is no general properties field. Up to 16 observed flag values can be attached as `.On`, `.Off` or `.Variant("compact")`. Bloodhog applies the site's [error privacy settings](errors.md#investigate-a-rollout).
