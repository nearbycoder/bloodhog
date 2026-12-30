#!/bin/sh
# Builds the program and drives its pages in a real headless Chrome.
# Needs node 22 or newer and a Chrome, whose program CHROME can name. BLOODHOG_BIN tests a program that is
# built already. Arguments go to `node --test`, such as --test-name-pattern=chart ./pages.test.mjs. Name the file
# with a pattern: node does not end a file in which no test matches.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)

if [ -z "${BLOODHOG_BIN:-}" ]; then
    out=$(mktemp -d)
    trap 'rm -rf "$out"' EXIT
    (cd "$root" && blood build app/cli -o "$out/bloodhog")
    BLOODHOG_BIN="$out/bloodhog"
fi
export BLOODHOG_BIN

cd "$root/tests/ui"
case "$*" in *.test.mjs*) ;; *) set -- "$@" ./*.test.mjs ;; esac
node --test --test-timeout=120000 "$@"
