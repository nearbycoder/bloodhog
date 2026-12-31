#!/usr/bin/env bash
# Run a disposable Bloodhog and a second, independent Blood service on this computer.
# From a source checkout, run examples/live/run.sh. In a kit, put both binaries beside this file.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/bloodhog-live.XXXXXXXX")
hog_pid=
demo_pid=
# shellcheck disable=SC2329  # Invoked by the EXIT trap, including on failed setup.
cleanup() {
    for pid in "$demo_pid" "$hog_pid"; do
        if [ -n "$pid" ]; then
            kill -TERM "$pid" 2>/dev/null || true
            wait "$pid" 2>/dev/null || true
        fi
    done
    rm -rf "$work"
}
trap 'cleanup' EXIT
trap 'exit 0' HUP INT TERM
hog=${BLOODHOG_BIN:-"$here/bloodhog"}
demo=${BLOODHOG_DEMO_BIN:-"$here/live-example"}
if [ ! -x "$hog" ] || [ ! -x "$demo" ]; then
    cd "$here/../.."
    [ -f workspace.blood ] || { echo "Missing demo binaries. Extract the entire kit first." >&2; exit 1; }
    hog="$work/bloodhog"
    demo="$work/live-example"
    blood pkg fetch
    blood build app/cli --offline --frozen -o "$hog"
    blood build examples/live --offline --frozen -o "$demo"
fi

# Ignore any production credentials, delivery options, default server and saved CLI settings.
cd "$here"
clean=(env -i PATH="$PATH" HOME="$work" BLOODHOG_CONFIG_DIR="$work/config")
local_cli() { "${clean[@]}" "$hog" "$@"; }
secret() { od -An -N20 -tx1 /dev/urandom | tr -d ' \n'; }
ready() {
    for _ in {1..200}; do
        if ! kill -0 "$1" 2>/dev/null; then break; fi
        if curl -qfs --max-time 1 --noproxy '*' "$2" >/dev/null && kill -0 "$1" 2>/dev/null; then return; fi
        sleep .05
    done
    echo "Could not start the sample service at $2. Run the demo again to use different ports." >&2
    return 1
}

port=$((20000 + RANDOM % 15000))
example=$((35000 + RANDOM % 15000))
url="http://127.0.0.1:$port"
local_page="http://127.0.0.1:$example"
setup=$(secret)
password=$(secret)
"${clean[@]}" BLOODHOG_SECURE_COOKIES=0 BLOODHOG_SETUP_TOKEN="$setup" "$hog" serve --local --port "$port" --data "$work/data" >"$work/hog.log" 2>&1 &
hog_pid=$!
ready "$hog_pid" "$url/readyz"
printf '%s\n%s\n' "$setup" "$password" | local_cli login "$url" --setup --email demo@example.com >/dev/null
key=$(local_cli sites-write create rally --id-mode consent | awk -F'|' '$1 == "dev public key" { print $2 }')
[[ $key =~ ^bhp_[a-zA-Z0-9_-]{43}$ ]] || { echo "Could not read the development key." >&2; exit 1; }
local_cli flags-write set fast-save --sites rally --env dev --rollout 100 --version 0 >/dev/null
"${clean[@]}" BLOODHOG_PORT="$port" DEMO_PORT="$example" BLOODHOG_KEY="$key" "$demo" &
demo_pid=$!
ready "$demo_pid" "$local_page/decision"
printf '\nOpen the demo at %s/\n' "$local_page"
printf 'The dashboard at %s uses this temporary sign-in.\n\n' "$url"
printf '    demo@example.com\n    %s\n\n' "$password"
printf 'Leave this terminal open. Ctrl-C stops both services and deletes the sample database.\n'
while kill -0 "$hog_pid" 2>/dev/null && kill -0 "$demo_pid" 2>/dev/null; do sleep 1; done
echo "A sample service stopped unexpectedly." >&2
exit 1
