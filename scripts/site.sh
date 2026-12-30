#!/bin/sh
# Builds the program of the website and asks it from outside for everything. Needs node.
# Not part of check.sh, so that a mistake in the website cannot hold back a release of bloodhog.
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
blood build app/site --frozen -o "$out/bloodhog-site"
BLOODHOG_SITE_BIN="$out/bloodhog-site" node --test tests/site/*.test.mjs
