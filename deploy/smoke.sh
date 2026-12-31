#!/usr/bin/env bash
# Runs bloodhog the way an operator does, and fails if one of the promises in docs/self-hosting.md
# does not hold: first login, events in and counted, pages and browser script there, handing over to a
# new container, a kill, a copy and putting that copy back.
#   deploy/smoke.sh image NAME       an image, with the limits the compose files set. Needs docker
#   deploy/smoke.sh program PATH     a program built for this machine
set -euo pipefail
usage() { sed -n '2,6s/^# *//p' "$0" >&2; exit 2; }
kind=${1:-}
what=${2:-}
[ -n "$what" ] || usage

work=$(mktemp -d)
id=bh-smoke-$$
owner=owner@example.com
password='correct horse battery'

fail() {
    echo "FAIL: $*" >&2
    for s in a b; do echo "--- log of $s" >&2; logs $s >&2 || true; done
    exit 1
}
ok() { echo "ok: $*"; }
free_port() { node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"; }

# What differs between an image and a program. Servers are called a and b and share one data folder.
# start S, stop S (SIGTERM, leaves the exit code in `code`), kill9 S, logs S, cli S ARGS, data SH (a script
# that runs in the data folder while no server does).
case "$kind" in
image)
    docker image inspect "$what" >/dev/null
    hard=(--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges)
    start() {
        docker run -d --name "$id-$1" "${hard[@]}" -v "$id:/data" -p 127.0.0.1::8080 "$what" >/dev/null
    }
    address() { echo "http://$(docker port "$id-$1" 8080/tcp | head -1)"; }
    stop() {
        docker stop -t 30 "$id-$1" >/dev/null
        code=$(docker inspect -f '{{.State.ExitCode}}' "$id-$1")
        docker rm "$id-$1" >/dev/null
    }
    kill9() { docker rm -f "$id-$1" >/dev/null; }
    logs() { docker logs "$id-$1" 2>&1; }
    inside=http://127.0.0.1:8080
    cli() { docker exec -i "$id-$1" bloodhog "${@:2}"; }
    data() { docker run --rm "${hard[@]}" -v "$id:/data" --entrypoint sh "$what" -euc "$1"; }
    alive() { [ "$(docker inspect -f '{{.State.Health.Status}}' "$id-$1")" = healthy ]; }
    cleanup() { docker rm -f "$id-a" "$id-b" >/dev/null 2>&1 || true; docker volume rm "$id" >/dev/null 2>&1 || true; rm -rf "$work"; }
    ;;
program)
    [ -x "$what" ] || { echo "$what is not a program" >&2; exit 2; }
    what=$(cd "$(dirname "$what")" && pwd)/$(basename "$what")
    port=$(free_port)
    inside=http://127.0.0.1:$port
    start() {
        env -i PATH="$PATH" HOME=/nonexistent BLOODHOG_LOCK_WAIT_S=60 \
            "$what" serve --local --port "$port" --data "$work/data" >"$work/$1.log" 2>&1 &
        echo $! >"$work/$1.pid"
    }
    address() { echo "$inside"; }
    stop() {
        code=0
        kill -TERM "$(cat "$work/$1.pid")"
        wait "$(cat "$work/$1.pid")" || code=$?
        rm "$work/$1.pid"
    }
    kill9() {
        kill -KILL "$(cat "$work/$1.pid")"
        wait "$(cat "$work/$1.pid")" 2>/dev/null || true
        rm "$work/$1.pid"
    }
    logs() { cat "$work/$1.log"; }
    cli() { env -i PATH="$PATH" HOME=/nonexistent BLOODHOG_CONFIG_DIR="$work/cli" "$what" "${@:2}"; }
    data() { (cd "$work/data" && sh -euc "$1"); }
    alive() { grep -q 'listening on port' "$work/$1.log" && env -i BLOODHOG_PORT="$port" "$what" healthcheck >/dev/null 2>&1; }
    cleanup() {
        for s in a b; do [ ! -f "$work/$s.pid" ] || kill -KILL "$(cat "$work/$s.pid")" 2>/dev/null || true; done
        rm -rf "$work"
    }
    ;;
*) usage ;;
esac
trap cleanup EXIT

ready() {
    for _ in $(seq 1 300); do
        if alive "$1" && [ "$(curl -s -m 2 -o /dev/null -w '%{http_code}' "$(address "$1")/readyz")" = 200 ]; then return; fi
        sleep 0.1
    done
    fail "$1 did not get ready in 30 s"
}
sign_up() { printf '%s\n' "$3" "$password" | cli "$1" login "$inside" --setup --email "$2" >"$work/out" 2>&1; } # S EMAIL TOKEN
sign_in() { printf '%s\n' "$password" | cli "$1" login "$inside" --email "$owner" >"$work/out" 2>&1 || fail "cannot sign in $2: $(cat "$work/out")"; } # S WHEN
count() { cli "$1" query trend --sites smoke --events smoke_test --measure events --interval total --traffic all --json; }
expect() { # S WANTED WHEN
    local said
    said=$(count "$1") || fail "$3: the query failed: $said"
    node -e 'const a = JSON.parse(process.argv[1]); process.exit(a.rows.flat().includes(+process.argv[2]) ? 0 : 1)' "$said" "$2" ||
        fail "$3: wanted $2 events, got $said"
}
send() { # S HOW_MANY
    local batch
    batch=$(node -e 'console.log(JSON.stringify({ batch: Array.from({ length: +process.argv[1] }, (_, i) => ({ event: "smoke_test", uuid: crypto.randomUUID(), distinct_id: "user-" + i })) }))' "$2")
    [ "$(curl -s -m 10 -H "Authorization: Bearer $key" -H 'Content-Type: application/json' -d "$batch" "$(address "$1")/v1/events")" = '{"status":1,"results":{}}' ] ||
        fail "$1 did not take $2 events"
}

if [ "$kind" = image ]; then
    [ "$(docker inspect -f '{{.Config.User}}' "$what")" = 10001:10001 ] || fail "the image runs as root"
    docker run --rm "${hard[@]}" --entrypoint sqlite3 "$what" --version >/dev/null || fail "there is no sqlite3"
    docker run --rm "${hard[@]}" --entrypoint test "$what" -s /etc/ssl/certs/ca-certificates.crt || fail "there are no certificates"
    if docker run --rm "${hard[@]}" "$what" healthcheck >/dev/null 2>&1; then fail "the health check passes without a server"; fi
    ok "the image has what it needs, does not run as root, and its health check can fail"
fi
start a
ready a
ok "starts and is healthy"

token=$(logs a | sed -n 's/.*setup token \([A-Za-z0-9_-]*\).*/\1/p')
[ -n "$token" ] || fail "the log has no setup token"
if sign_up a "$owner" wrong; then fail "a wrong setup token was taken"; fi
sign_up a "$owner" "$token" || fail "the setup token was refused: $(cat "$work/out")"
if sign_up a second@example.com "$token"; then fail "the setup token worked twice"; fi
ok "the setup token of the log makes the first user, once"

key=$(cli a sites-write create smoke | sed -n 's/^prod public key|//p')
[ -n "$key" ] || fail "a new site has no key"
send a 25
expect a 25 "after sending"
ok "events are stored and counted"

# The table of countries is in the program. The address belongs to a registry in Amsterdam.
said=$(curl -s -m 10 -H "Authorization: Bearer $key" -H 'Content-Type: application/json' -H 'X-Forwarded-For: 193.0.6.139' \
    -d '{"event":"smoke_country","source":"web","timestamp":"'"$(node -p 'new Date(Date.now() - 1000).toISOString()')"'"}' "$(address a)/v1/events")
said+=$(cli a query trend --sites smoke --events smoke_country --measure events --interval total --by country --traffic all)
[[ $said == *'NL|1'* ]] || fail "a visitor from the Netherlands is not there: $said"
ok "a visitor has a country"

# What a browser gets is compiled into the program.
page=$(curl -fsS -m 5 "$(address a)/login") || fail "there is no page to sign in"
for name in style.css ui.wasm; do
    file=$(grep -o "/assets/[0-9a-f]*/" <<<"$page" | head -n 1)$name
    [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$(address a)$file")" = 200 ] || fail "the page's file $file is missing"
done
script=$(curl -fsS -m 5 "$(address a)/t.js?k=$key") || fail "there is no counter for the site"
[[ $script == *'"m":"consent"'* ]] || fail "the counter does not know the mode of its site"
ok "the pages, their files and the browser script are there"

# A live change has to reach the published port. Neither the stream nor the watcher uses an
# admin key. Check the same decision and trace after each replacement, including the restore.
revision() {
    local latest
    for _ in $(seq 1 150); do
        latest=$(sed -n 's/^data: *{"revision":"\([^"]*\)"}.*/\1/p' "$work/stream" | tail -1)
        if [ -n "$latest" ] && [ "$latest" != "$1" ]; then printf '%s' "$latest"; return; fi
        sleep 0.1
    done
    return 1
}
features() {
    local flags stack
    flags=$(cli "$1" --json flags-watch fast-save --key "$key" --url "$inside" --once) || fail "flag check failed $2"
    node -e 'process.exit(JSON.parse(process.argv[1])["fast-save"]?.value === true ? 0 : 1)' "$flags" || fail "flag not on $2"
    stack=$(cli "$1" trace smoke save-checkpoint --traffic all --full) || fail "trace not found $2"
    [[ $stack == *readCheckpoint*"save.js:92:11"* ]] || fail "missing frame $2"
}
cli a flags-write set fast-save --sites smoke --version 0 --rollout 100 >/dev/null
: >"$work/stream"
curl -fsSN -m 45 "$(address a)/flags/live/?token=$key" >"$work/stream" &
watcher=$!
first=$(revision "") || fail "no initial flag revision"
cli a flags-write set fast-save --sites smoke --version 1 --enabled >/dev/null
revision "$first" >/dev/null || fail "no live flag update"
kill "$watcher" 2>/dev/null || true
wait "$watcher" 2>/dev/null || true
curl -fsS -m 10 -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
    --data-binary @- "$(address a)/v1/events" >/dev/null <<'JSON'
{"event":"$exception","source":"web","release":"smoke","properties":{
  "$exception_fingerprint":"save-checkpoint",
  "$exception_type":"RangeError",
  "$exception_message":"Unsupported checkpoint",
  "$exception_stack_trace":"RangeError: Unsupported checkpoint\n    at readCheckpoint (https://cdn.example.com/assets/save.js:92:11)"
}}
JSON
features a "after reporting"
ok "a live flag edit reaches a watcher and a stack frame reaches Errors"

start b
sleep 1
if alive b; then fail "two servers use one data folder"; fi
began=$(date +%s)
stop a
took=$(($(date +%s) - began))
[ "$code" = 0 ] && [ "$took" -lt 12 ] || fail "SIGTERM ended with $code after $took s"
ready b
sign_in b "after the change of servers"
expect b 25 "after the change of servers"
features b "after the change of servers"
ok "a new server waits for the old one, which took $took s to end, and has its events"

send b 17
kill9 b
start a
ready a
sign_in a "after a kill"
expect a 42 "after a kill"
features a "after a kill"
ok "nothing is lost when the server is killed"

copy=$(cli a backup --json | node -e 'console.log(JSON.parse(require("fs").readFileSync(0)).rows[0][0])')
cli a backup --check "$copy" >/dev/null || fail "the copy is not good"
send a 8
expect a 50 "after the copy"
stop a
[ "$code" = 0 ] || fail "SIGTERM ended with $code"
# The steps of docs/self-hosting.md, "Restore".
data "mkdir before-restore
for f in bloodhog.db bloodhog.db-wal bloodhog.db-shm; do [ ! -e \$f ] || mv \$f before-restore/; done
cp backups/$(basename "$copy") bloodhog.db"
start b
ready b
sign_in b "after the restore"
expect b 42 "after the restore"
features b "after the restore"
stop b
[ "$code" = 0 ] || fail "SIGTERM ended with $code"
ok "a copy can be made while it runs, and put back"
