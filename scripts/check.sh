#!/bin/sh
# Everything that must pass before a commit. Arguments go to `blood test`, such as a test name.
set -eu
cd "$(dirname "$0")/.."

long=$(git ls-files --cached --others --exclude-standard -- '*.blood' '*.js' '*.mjs' '*.sh' |
    while read -r file; do [ -f "$file" ] && [ "$(wc -l <"$file")" -ge 800 ] && echo "$file"; done || true)
if [ -n "$long" ]; then
    echo "over 800 lines, split it: $long" >&2
    exit 1
fi

# Needs node. Without it the pages may be older than their sources, which nobody would notice.
node scripts/build-ui.mjs --check

blood check --frozen
blood lint
blood test --frozen "$@"

# The website from outside. Left out when only some tests are asked for.
[ $# = 0 ] || exit 0
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
blood build app/site --frozen -o "$out/bloodhog-site"
BLOODHOG_SITE_BIN="$out/bloodhog-site" node --test tests/site/*.test.mjs
