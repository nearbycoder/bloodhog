#!/bin/sh
# Builds the program and drives it from outside with real SDKs, MCP clients, REST and the CLI.
# Needs node 22.13 or newer. BLOODHOG_BIN tests a program that is built already. SEED repeats a run.
# Arguments go to `node --test`, such as numbers.test.mjs.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)

if [ -z "${BLOODHOG_BIN:-}" ]; then
    out=$(mktemp -d)
    trap 'rm -rf "$out"' EXIT
    (cd "$root" && blood build app/cli -o "$out/bloodhog")
    BLOODHOG_BIN="$out/bloodhog"
fi
export BLOODHOG_BIN

cd "$root/tests/e2e"
[ -d node_modules ] || npm ci --ignore-scripts --no-audit --no-fund
node --test --test-timeout=300000 "$@"
